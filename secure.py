"""Contraseñas guardadas con huella (Touch ID) o Windows Hello.

Opcional y por elección del usuario: el PIN del DNIe o la contraseña de un certificado se guardan en el
almacén del sistema (Llavero de macOS, Administrador de credenciales de Windows) y, para leerlos, DocGuard
exige antes verificar la identidad con la huella o Windows Hello (en Mac, también vale la contraseña del Mac).
Nada se guarda sin que el usuario lo pida y siempre se puede olvidar."""

import json
import os
import subprocess
import sys
import threading

import core

SERVICE = "DocGuard"


def _index_path():
    return os.path.join(core.config_dir(), "claves_guardadas.json")


def _index():
    try:
        with open(_index_path(), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _write_index(d):
    with open(_index_path(), "w", encoding="utf-8") as f:
        json.dump(d, f)


def _keyring():
    import keyring
    try:  # en el programa empaquetado no se descubren las extensiones: se elige la del sistema
        if sys.platform == "darwin":
            from keyring.backends.macOS import Keyring
        elif sys.platform == "win32":
            from keyring.backends.Windows import WinVaultKeyring as Keyring
        else:
            return keyring
        keyring.set_keyring(Keyring())
    except Exception:
        pass
    return keyring


# ---- verificación de identidad -------------------------------------------------

_HELLO_PS = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Wait-Op($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
if ($a[0] -eq 'check') {
  Wait-Op ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
} else {
  Wait-Op ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($a[1])) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
}
"""


def _ps(*args, timeout=180):
    """Ejecuta el script de Windows Hello en PowerShell (solo Windows). Devuelve (salida, errores)."""
    arr = "$a = @(" + ",".join("'" + x.replace("'", "''") + "'" for x in args) + "); "
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", arr + _HELLO_PS],
                       capture_output=True, text=True, timeout=timeout, creationflags=0x08000000)
    return (r.stdout or "").strip(), (r.stderr or "").strip()


def status():
    """{'available': bool, 'method': 'touchid'|'hello'|None, 'label': texto para el usuario}"""
    try:
        _keyring()
        if sys.platform == "darwin":
            from LocalAuthentication import LAContext, LAPolicyDeviceOwnerAuthentication, LAPolicyDeviceOwnerAuthenticationWithBiometrics
            bio, _ = LAContext().canEvaluatePolicy_error_(LAPolicyDeviceOwnerAuthenticationWithBiometrics, None)
            ok, _ = LAContext().canEvaluatePolicy_error_(LAPolicyDeviceOwnerAuthentication, None)
            return {"available": bool(ok), "method": "touchid", "label": "Touch ID" if bio else "la contraseña del Mac"}
        if sys.platform == "win32":
            out, _ = _ps("check", timeout=30)
            return {"available": out.strip() == "Available", "method": "hello", "label": "Windows Hello"}
    except Exception:
        pass
    return {"available": False, "method": None, "label": ""}


def verify(reason):
    """Pide la huella / Windows Hello. Devuelve (True, '') o (False, motivo)."""
    if sys.platform == "darwin":
        from LocalAuthentication import LAContext, LAPolicyDeviceOwnerAuthentication
        done, res = threading.Event(), {}

        def reply(ok, err):
            res["ok"] = bool(ok)
            res["err"] = str(err.localizedDescription()) if err is not None else ""
            done.set()
        LAContext().evaluatePolicy_localizedReason_reply_(LAPolicyDeviceOwnerAuthentication, reason, reply)
        if not done.wait(120):
            return False, "Tiempo agotado."
        return res.get("ok", False), res.get("err", "")
    if sys.platform == "win32":
        out, err = _ps("verify", reason)
        return out.strip() == "Verified", ("" if out.strip() == "Verified" else (err or out or "Verificación cancelada."))
    return False, "No disponible en este sistema."


# ---- almacén -------------------------------------------------------------------

def has(key):
    return key in _index()


def save(key, secret, label=""):
    _keyring().set_password(SERVICE, key, secret)
    idx = _index()
    idx[key] = {"label": label}
    _write_index(idx)


def load(key, reason):
    """Verifica la identidad y devuelve el secreto guardado (None si no hay)."""
    if not has(key):
        return None
    ok, why = verify(reason)
    if not ok:
        raise ValueError(f"No se verificó tu identidad{': ' + why if why else ''}.")
    return _keyring().get_password(SERVICE, key)


def delete(key):
    try:
        _keyring().delete_password(SERVICE, key)
    except Exception:
        pass
    idx = _index()
    if idx.pop(key, None) is not None:
        _write_index(idx)

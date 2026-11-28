"""Certificados del propio sistema: Llavero de macOS y almacén «Personal» de Windows.

Permite firmar con un certificado ya instalado (por ejemplo el de la FNMT) SIN exportarlo: la clave privada no
sale nunca del sistema. La firma la hace el propio sistema, que es quien pide el permiso, la contraseña o el PIN
(Llavero: «Permitir» / contraseña del Mac; Windows: la ventana del proveedor de claves).

  identities()            -> certificados con clave privada y uso de firma
  chain(id)               -> cadena de certificación (DER), el del firmante primero
  sign(id, data, alg)     -> firma PKCS#1 v1.5 de `data` con SHA-256/384/512/1 (RSA)
El `id` es la huella SHA-1 del certificado (igual en los dos sistemas)."""

import base64
import hashlib
import json
import os
import subprocess
import sys

HASHES = {"sha1": "SHA1", "sha256": "SHA256", "sha384": "SHA384", "sha512": "SHA512"}


def supported():
    return sys.platform in ("darwin", "win32")


def store_name():
    return "Llavero de macOS" if sys.platform == "darwin" else "Almacén de certificados de Windows"


def _describe(der):
    """Datos para mostrar de un certificado y si sirve para firmar (firma digital o no repudio)."""
    from asn1crypto import x509
    c = x509.Certificate.load(der)
    ku = c.key_usage_value.native if c.key_usage_value is not None else None
    sign_ok = ku is None or bool({"digital_signature", "non_repudiation", "content_commitment"} & set(ku))
    v = c["tbs_certificate"]["validity"]
    import datetime
    now = datetime.datetime.now(datetime.timezone.utc)
    cn = c.subject.native.get("common_name") or c.subject.human_friendly
    return {"id": hashlib.sha1(der).hexdigest().upper(), "name": cn,
            "issuer": c.issuer.native.get("common_name") or c.issuer.human_friendly,
            "valid_from": v["not_before"].native.strftime("%d/%m/%Y"), "valid_to": v["not_after"].native.strftime("%d/%m/%Y"),
            "expired": v["not_after"].native < now, "not_yet": v["not_before"].native > now,
            "sign_ok": sign_ok, "ca": bool(c.ca), "key_algo": c.public_key.algorithm}


# =====================================================================================
# macOS
# =====================================================================================

def _mac_identities(keychain_path=None):
    import Security as S
    keychain_path = keychain_path or os.environ.get("DOCGUARD_TEST_KEYCHAIN")  # solo pruebas
    q = {S.kSecClass: S.kSecClassIdentity, S.kSecReturnRef: True, S.kSecMatchLimit: S.kSecMatchLimitAll}
    if keychain_path:  # solo para pruebas: buscar en un llavero concreto
        st, kc = S.SecKeychainOpen(keychain_path.encode(), None)
        q[S.kSecMatchSearchList] = [kc]
    st, items = S.SecItemCopyMatching(q, None)
    out = []
    if st != 0 or not items:
        return out
    for ident in items:
        st, cert = S.SecIdentityCopyCertificate(ident, None)
        if st != 0:
            continue
        der = bytes(S.SecCertificateCopyData(cert))
        out.append((der, ident, cert))
    return out


def _mac_find(cid, keychain_path=None):
    for der, ident, cert in _mac_identities(keychain_path):
        if hashlib.sha1(der).hexdigest().upper() == cid.upper():
            return der, ident, cert
    raise ValueError("No se encuentra ese certificado en el Llavero. ¿Se ha quitado o está bloqueado?")


def _mac_all_certs(keychain_path=None):
    """Todos los certificados (DER) de los llaveros: sirven para reconstruir la cadena del firmante."""
    import Security as S
    keychain_path = keychain_path or os.environ.get("DOCGUARD_TEST_KEYCHAIN")
    q = {S.kSecClass: S.kSecClassCertificate, S.kSecReturnRef: True, S.kSecMatchLimit: S.kSecMatchLimitAll}
    if keychain_path:
        st, kc = S.SecKeychainOpen(keychain_path.encode(), None)
        q[S.kSecMatchSearchList] = [kc]
    st, items = S.SecItemCopyMatching(q, None)
    return [bytes(S.SecCertificateCopyData(c)) for c in (items or [])] if st == 0 else []


def _mac_chain(cid, keychain_path=None):
    import Security as S
    from asn1crypto import x509
    der, ident, cert = _mac_find(cid, keychain_path)
    out = [der]
    try:
        st, trust = S.SecTrustCreateWithCertificates(cert, S.SecPolicyCreateBasicX509(), None)
        if st == 0:
            S.SecTrustEvaluateWithError(trust, None)  # construye la cadena (aunque no sea de confianza)
            chain = S.SecTrustCopyCertificateChain(trust) if hasattr(S, "SecTrustCopyCertificateChain") else None
            if chain:
                out = [bytes(S.SecCertificateCopyData(c)) for c in chain]
    except Exception:
        pass
    if len(out) == 1:  # el sistema no la completó: se busca el emisor por nombre en los llaveros
        try:
            pool = [(c, x509.Certificate.load(c)) for c in _mac_all_certs(keychain_path)]
            cur = x509.Certificate.load(out[0])
            for _ in range(5):
                if cur.self_signed != "no":
                    break
                nxt = next(((raw, c) for raw, c in pool if c.subject.dump() == cur.issuer.dump() and raw not in out), None)
                if not nxt:
                    break
                out.append(nxt[0])
                cur = nxt[1]
        except Exception:
            pass
    return out


def _mac_sign(cid, data, alg, keychain_path=None):
    import Security as S
    from Foundation import NSData
    algos = {"sha1": S.kSecKeyAlgorithmRSASignatureMessagePKCS1v15SHA1, "sha256": S.kSecKeyAlgorithmRSASignatureMessagePKCS1v15SHA256,
             "sha384": S.kSecKeyAlgorithmRSASignatureMessagePKCS1v15SHA384, "sha512": S.kSecKeyAlgorithmRSASignatureMessagePKCS1v15SHA512}
    if alg not in algos:
        raise ValueError(f"Algoritmo no admitido: {alg}")
    der, ident, cert = _mac_find(cid, keychain_path)
    st, key = S.SecIdentityCopyPrivateKey(ident, None)
    if st != 0 or key is None:
        raise ValueError("El sistema no da acceso a la clave privada de este certificado.")
    sig, err = S.SecKeyCreateSignature(key, algos[alg], NSData.dataWithBytes_length_(data, len(data)), None)
    if sig is None:
        msg = str(err.localizedDescription()) if err is not None else "desconocido"
        if "denied" in msg.lower() or "cancel" in msg.lower() or "-128" in msg:
            raise ValueError("No se ha permitido el uso de la clave (¿cancelaste el aviso del Llavero?).")
        raise ValueError(f"El Llavero no ha podido firmar: {msg}")
    return bytes(sig)


# =====================================================================================
# Windows (a través de PowerShell y .NET: sirve para claves CNG y CAPI y deja que Windows pida el PIN o la contraseña)
# =====================================================================================

_PS_COMMON = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "

_PS_LIST = _PS_COMMON + r"""
$r = @(Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.HasPrivateKey } | ForEach-Object { [Convert]::ToBase64String($_.RawData) })
ConvertTo-Json -InputObject $r -Compress
"""

_PS_CHAIN = _PS_COMMON + r"""
$c = Get-Item ("Cert:\CurrentUser\My\" + $env:DG_ID)
$ch = New-Object System.Security.Cryptography.X509Certificates.X509Chain
$ch.ChainPolicy.RevocationMode = 'NoCheck'
[void]$ch.Build($c)
$r = @($ch.ChainElements | ForEach-Object { [Convert]::ToBase64String($_.Certificate.RawData) })
ConvertTo-Json -InputObject $r -Compress
"""

_PS_SIGN = _PS_COMMON + r"""
$c = Get-Item ("Cert:\CurrentUser\My\" + $env:DG_ID)
$hash = [Convert]::FromBase64String($env:DG_HASH)
$alg = [System.Security.Cryptography.HashAlgorithmName]::$($env:DG_ALG)
$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c)
if ($rsa -eq $null) { throw 'La clave de este certificado no es RSA o no se puede usar para firmar.' }
[Convert]::ToBase64String($rsa.SignHash($hash, $alg, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1))
"""


def _ps(script, env=None, timeout=300):
    e = dict(os.environ)
    e.update(env or {})
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
                       capture_output=True, text=True, timeout=timeout, env=e, creationflags=0x08000000)
    if r.returncode != 0:
        raise ValueError((r.stderr or r.stdout or "Error de Windows al usar el certificado").strip().splitlines()[0][:300])
    return (r.stdout or "").strip()


def _json_list(out):
    v = json.loads(out or "[]")
    return v if isinstance(v, list) else [v]


# =====================================================================================
# API común
# =====================================================================================

def identities(keychain_path=None):
    """Certificados del sistema con clave privada y uso de firma, los válidos primero."""
    if sys.platform == "darwin":
        ders = [d for d, _, _ in _mac_identities(keychain_path)]
    elif sys.platform == "win32":
        ders = [base64.b64decode(b) for b in _json_list(_ps(_PS_LIST, timeout=60))]
    else:
        return []
    out = []
    for der in ders:
        try:
            d = _describe(der)
        except Exception:
            continue
        if d["sign_ok"] and not d["ca"]:
            out.append(d)
    out.sort(key=lambda d: (d["expired"] or d["not_yet"], d["name"].lower()))
    seen, uniq = set(), []
    for d in out:  # la misma identidad puede aparecer en dos llaveros
        if d["id"] not in seen:
            seen.add(d["id"])
            uniq.append(d)
    return uniq


def chain(cid, keychain_path=None):
    """Cadena de certificación en DER (el del firmante primero)."""
    if sys.platform == "darwin":
        return _mac_chain(cid, keychain_path)
    if sys.platform == "win32":
        return [base64.b64decode(b) for b in _json_list(_ps(_PS_CHAIN, {"DG_ID": cid}, timeout=60))]
    raise ValueError("No disponible en este sistema.")


def sign(cid, data, alg="sha256", keychain_path=None):
    """Firma `data` (PKCS#1 v1.5) con la clave privada del certificado `cid`. El sistema pide permiso si hace falta."""
    alg = alg.lower().replace("-", "")
    if alg not in HASHES:
        raise ValueError(f"Algoritmo no admitido: {alg}")
    if sys.platform == "darwin":
        return _mac_sign(cid, data, alg, keychain_path)
    if sys.platform == "win32":
        digest = hashlib.new(alg, data).digest()
        out = _ps(_PS_SIGN, {"DG_ID": cid, "DG_HASH": base64.b64encode(digest).decode(), "DG_ALG": HASHES[alg]})
        return base64.b64decode(out)
    raise ValueError("No disponible en este sistema.")

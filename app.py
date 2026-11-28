"""DocGuard V1: abre la interfaz web en una ventana nativa (o en el navegador).

  DocGuard              ventana nativa (pywebview)
  DocGuard --browser    usa el navegador predeterminado
  DocGuard --selftest   comprueba el funcionamiento sin abrir ventana
"""

import os
import subprocess
import sys
import time
import webbrowser

import server


def _mark_icons(paths):
    """Mac: icono de estado y etiquetas en los PDF guardados (si está activado)."""
    import threading

    import records
    import status_icons
    if sys.platform == "darwin" and records.settings().get("iconos_estado", True):
        threading.Thread(target=lambda: [status_icons.mark_file(p) for p in paths or ()], daemon=True).start()


def _integration_startup():
    """Accesos desde otros programas (menú PDF de Imprimir, «Enviar a», escucha del botón de Word)."""
    import integracion
    integracion.refresh_at_startup()


def _windows_icons():
    """Windows: miniaturas con icono de estado en el Explorador (solo para este usuario, sin permisos)."""
    import records
    import status_icons
    if sys.platform == "win32":
        try:
            status_icons.windows_open_with()
        except Exception:
            pass
    if sys.platform == "win32" and records.settings().get("iconos_estado", True):
        try:
            status_icons.windows_register(True)
        except Exception:
            pass


_SHARE_PICKERS = []
APP_URL = None  # dirección de la interfaz (con su clave): la comparten todas las ventanas


def make_window(x=None, y=None, width=1320, height=880, maximized=False, url=None):
    """Abre una ventana de DocGuard. Todas usan el mismo servidor: comparten documentos y pestañas.
    `url`: dirección distinta para esta ventana (p. ej. con «&open=…» para arrancar con un documento)."""
    import webview
    api = Api()
    win = webview.create_window(f"DocGuard {server.core.VERSION}", url or APP_URL, js_api=api, width=width, height=height, x=x, y=y,
                                min_size=(700, 450), maximized=maximized)
    api._win = win  # para que set_title cambie el título de su propia ventana
    if sys.platform == "win32":
        def repaint():  # fuerza a WebView2 a repintar cuando la interfaz ya ha cargado
            win.resize(win.width + 1, win.height)
            win.resize(win.width - 1, win.height)
        win.events.loaded += repaint
    return win


def _screen():
    import webview
    sc = webview.screens[0] if webview.screens else None
    size = (sc.width, sc.height) if sc else (1440, 900)
    if sys.platform == "win32":  # zona útil: sin la barra de tareas (si no, tapa el borde de las ventanas)
        try:
            import ctypes
            from ctypes import wintypes
            u32, r = ctypes.windll.user32, wintypes.RECT()
            if u32.SystemParametersInfoW(0x0030, 0, ctypes.byref(r), 0):  # SPI_GETWORKAREA
                k = size[0] / (u32.GetSystemMetrics(0) or size[0])  # a la escala que usa pywebview
                return (round((r.right - r.left) * k), round((r.bottom - r.top) * k))
        except Exception:
            pass
    return size


def new_window():
    import webview
    n = len(webview.windows)
    make_window(x=60 + 30 * n, y=60 + 30 * n)


def arrange(mode="mosaico"):
    """Coloca las ventanas en mosaico (repartidas por la pantalla) o en cascada."""
    import math

    import webview
    wins = list(webview.windows)
    if not wins:
        return
    W, H = _screen()
    top = 25 if sys.platform == "darwin" else 0  # barra de menús del Mac
    if mode == "cascada":
        w, h = int(W * 0.7), int((H - top) * 0.8)
        for i, win in enumerate(wins):
            win.resize(w, h)
            win.move(30 + 32 * i, top + 10 + 32 * i)
        return
    cols = math.ceil(math.sqrt(len(wins)))
    rows = math.ceil(len(wins) / cols)
    w, h = W // cols, (H - top) // rows
    for i, win in enumerate(wins):
        win.resize(max(700, w), max(450, h))
        win.move((i % cols) * w, top + (i // cols) * h)


class Api:
    """Funciones que la interfaz puede llamar dentro de la ventana nativa."""

    _win = None

    def set_title(self, name):
        """Título de la ventana (lo que se ve en la barra de tareas): el documento abierto y la versión."""
        base = f"DocGuard {server.core.VERSION}"
        if self._win:
            self._win.set_title(f"{name} — {base}" if name else base)

    def new_window(self):
        new_window()

    def restart_to_update(self):
        """Cierra DocGuard; un script instala la versión descargada y la vuelve a abrir."""
        import updater

        import webview
        try:
            updater.close_others()  # otras copias de DocGuard abiertas: se cierran antes (guardando su recuperación)
        except Exception:
            pass
        if updater.apply_on_exit():
            # El script espera a que este proceso termine; cerrar las ventanas no siempre lo cierra
            # (se quedaba la rueda girando), así que se sale del todo al momento.
            import threading
            threading.Timer(0.3, lambda: os._exit(0)).start()
            for w in list(webview.windows):
                try:
                    w.hide()
                except Exception:
                    pass
            return True
        return False

    def arrange(self, mode):
        arrange(mode)

    def save_result(self, rid):
        import webview
        files = server.RESULTS.get(rid)
        if not files:
            return None
        win = webview.windows[0]
        dialogs = getattr(webview, "FileDialog", None)
        save_t = dialogs.SAVE if dialogs else webview.SAVE_DIALOG
        folder_t = dialogs.FOLDER if dialogs else webview.FOLDER_DIALOG
        if len(files) == 1:
            ext = os.path.splitext(files[0][0])[1].lower()
            kinds = {".pdf": "PDF", ".docx": "Word", ".txt": "Texto", ".zip": "ZIP", ".png": "PNG", ".jpg": "JPEG"}
            try:  # el diálogo solo deja guardar con la extensión correcta
                r = win.create_file_dialog(save_t, save_filename=files[0][0],
                                           file_types=(f"{kinds.get(ext, ext.lstrip('.').upper())} (*{ext})",) if ext else ())
            except Exception:
                r = win.create_file_dialog(save_t, save_filename=files[0][0])
            folder = False
        else:
            r = win.create_file_dialog(folder_t)
            folder = True
        if not r:
            return None
        target = r if isinstance(r, str) else r[0]
        paths = server.save_result_to(rid, target, folder)
        _mark_icons(paths)
        return paths

    def mark_folder(self):
        """Pone el icono de estado a los PDF de una carpeta (Mac)."""
        import webview

        import status_icons
        dialogs = getattr(webview, "FileDialog", None)
        r = webview.windows[0].create_file_dialog(dialogs.FOLDER if dialogs else webview.FOLDER_DIALOG)
        if not r:
            return None
        return status_icons.mark_folder(r if isinstance(r, str) else r[0])

    def icons_setting(self, enable=None):
        """Lee o cambia «iconos de estado» (en Windows, registra o quita las miniaturas)."""
        import records

        import status_icons
        if enable is not None:
            records.save_settings(iconos_estado=bool(enable))
            status_icons.windows_register(bool(enable))
            if not enable and status_icons.windows_machine_status():
                status_icons.windows_register_machine(False)
        return {"enabled": records.settings().get("iconos_estado", True), "platform": sys.platform,
                "machine": status_icons.windows_machine_status(),
                "notice_seen": bool(records.settings().get("aviso_iconos_windows"))}

    def icons_notice_seen(self):
        import records
        records.save_settings(aviso_iconos_windows=True)
        return True

    def integration(self, kind=None, enable=None):
        """Lee o cambia la integración con otros programas: kind = pdf_service | send_to | word | browser."""
        import integracion
        ok = None
        if kind and enable is not None:
            fn = {"pdf_service": integracion.mac_pdf_service, "send_to": integracion.windows_send_to,
                  "word": integracion.word_addin, "browser": integracion.browser_ext}[kind]
            ok = bool(fn(bool(enable)))
            if kind in ("word", "browser") and enable and ok:
                integracion.ensure_listener()
        return dict(integracion.status(), ok=ok)

    def icons_machine(self, enable=True):
        """Windows: activa las miniaturas para todo el equipo (pide permiso de administrador una vez)."""
        import status_icons
        return status_icons.windows_register_machine(bool(enable))

    def share(self, did, x=0, y=0):
        """Compartir el documento abierto (con sus cambios). Mac: la hoja del sistema (AirDrop, Mail,
        Mensajes, Notas…) junto al botón pulsado (x, y en la ventana). Windows: devuelve la ruta y la
        interfaz ofrece correo, copiar el archivo o mostrarlo en el Explorador."""
        import tempfile

        import webview
        d = server.DOCS.get(did)
        if not d:
            return None
        with server.LOCK:
            data = d.pdf_bytes() if d.doc else d.orig
        name = (os.path.splitext(d.name)[0] + ".pdf") if d.doc else d.name
        folder = tempfile.mkdtemp(prefix="docguard_compartir_")
        path = os.path.join(folder, name)
        with open(path, "wb") as f:
            f.write(data)
        if sys.platform != "darwin":
            return {"path": path, "how": "menu"}
        win = (webview.active_window() if hasattr(webview, "active_window") else None) or webview.windows[0]

        def show():
            from AppKit import NSURL, NSMakeRect, NSMinYEdge, NSSharingServicePicker
            view = win.native.contentView()
            h = view.bounds().size.height
            picker = NSSharingServicePicker.alloc().initWithItems_([NSURL.fileURLWithPath_(path)])
            _SHARE_PICKERS[:] = [picker]  # que no se libere mientras está abierta
            picker.showRelativeToRect_ofView_preferredEdge_(NSMakeRect(float(x), h - float(y), 1, 1), view, NSMinYEdge)
        from PyObjCTools import AppHelper
        AppHelper.callAfter(show)
        return {"path": path, "how": "picker"}

    def copy_file(self, path):
        """Windows: copia el archivo al portapapeles (para pegarlo en WhatsApp, Teams, una carpeta…)."""
        if sys.platform == "win32":
            r = subprocess.run(["powershell", "-NoProfile", "-Command", "Set-Clipboard -LiteralPath $env:DG_FILE"],
                               env=dict(os.environ, DG_FILE=path), capture_output=True, creationflags=0x08000000)
            return r.returncode == 0
        return False

    def email(self, path):
        """Abre un correo nuevo con el archivo adjunto (Mail en macOS, Outlook en Windows)."""
        try:
            if sys.platform == "darwin":
                subprocess.Popen(["open", "-a", "Mail", path])
                return "mail"
            if sys.platform == "win32":
                import shutil
                outlook = shutil.which("outlook") or next((p for p in (
                    r"C:\Program Files\Microsoft Office\root\Office16\OUTLOOK.EXE",
                    r"C:\Program Files (x86)\Microsoft Office\root\Office16\OUTLOOK.EXE") if os.path.exists(p)), None)
                if outlook:
                    subprocess.Popen([outlook, "/a", path])
                    return "outlook"
        except Exception:
            pass
        self.reveal(path)
        return "reveal"

    def pick_folder(self):
        """Elige una carpeta (p. ej. para la copia automática del historial)."""
        import webview
        dialogs = getattr(webview, "FileDialog", None)
        r = webview.windows[0].create_file_dialog(dialogs.FOLDER if dialogs else webview.FOLDER_DIALOG)
        return (r if isinstance(r, str) else r[0]) if r else None

    def print_pdf(self, did):
        """Mac: la ventana nativa no imprime PDFs; se abre el documento (con los cambios) en Vista Previa."""
        import tempfile
        d = server.DOCS.get(did)
        if not d or not d.doc:
            return None
        with server.LOCK:
            data = d.pdf_bytes()
        folder = tempfile.mkdtemp(prefix="docguard_")
        path = os.path.join(folder, os.path.splitext(d.name)[0] + ".pdf")
        with open(path, "wb") as f:
            f.write(data)
        subprocess.Popen(["open", "-a", "Preview", path])
        return path

    def open_result(self, rid):
        """Abre un resultado (p. ej. el PDF de prueba de firma) con el programa predeterminado."""
        import tempfile
        files = server.RESULTS.get(rid)
        if not files:
            return None
        folder = tempfile.mkdtemp(prefix="docguard_")
        path = server.save_result_to(rid, folder, True)[0]
        if sys.platform == "darwin":
            subprocess.Popen(["open", path])
        elif sys.platform == "win32":
            os.startfile(path)
        else:
            subprocess.Popen(["xdg-open", path])
        return path

    def compose(self, url):
        """Abre un correo nuevo (mailto:) en el programa de correo predeterminado; no lo envía."""
        if not str(url).startswith("mailto:"):
            return False
        return webbrowser.open(url)

    def reveal(self, path):
        if sys.platform == "darwin":
            subprocess.Popen(["open", "-R", path])
        elif sys.platform == "win32":
            subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
        else:
            subprocess.Popen(["xdg-open", os.path.dirname(path)])


def _test_p12(cn="Autotest DocGuard"):
    """Certificado de prueba generado al vuelo (contraseña «x»)."""
    import datetime

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(1).not_valid_before(now - datetime.timedelta(minutes=5))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.KeyUsage(digital_signature=True, content_commitment=True, key_encipherment=False,
                                         data_encipherment=False, key_agreement=False, key_cert_sign=False,
                                         crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
            .sign(key, hashes.SHA256()))
    return pkcs12.serialize_key_and_certificates(b"t", key, cert, None, serialization.BestAvailableEncryption(b"x"))


def _selftest_markup_objects():
    """Resaltar por líneas seleccionadas, cambiar el aspecto de una forma y copiar/pegar un campo."""
    import pymupdf as fitz

    import editor
    doc = fitz.open()
    p = doc.new_page()
    p.insert_text((72, 100), "Primera línea del contrato", fontsize=12)
    p.insert_text((72, 118), "Segunda línea del contrato", fontsize=12)
    w = editor.reading_words(doc[0])
    rect = lambda a, b: [w[a]["bbox"][0], w[a]["bbox"][1], w[b]["bbox"][2], w[b]["bbox"][3]]
    editor.add_markup(doc, 0, "highlight", [rect(2, 3), rect(4, 5)], "#39ff14")
    editor.add_markup(doc, 0, "underline", [rect(4, 7)], "#1a4fd6")
    editor.add_shape(doc, 0, "rect", [100, 400, 200, 480], dash="discontinua", width=3)
    shape = next(a for a in editor.annotations(doc[0]) if a.get("style"))
    editor.style_annotation(doc, 0, shape["xref"], stroke="#1a4fd6", fill="#ffe066", dash="punteada", opacity=0.6)
    style = next(a for a in editor.annotations(doc[0]) if a.get("style"))["style"]
    editor.add_widget(doc, 0, "text", [100, 200, 250, 224], "nombre", value="Ana")
    spec = editor.copy_object(doc, 0, "widget", editor.widgets(doc[0])[0]["xref"])
    editor.paste_object(doc, 0, spec, 300, 200)
    fields = {x["name"]: x["value"] for x in editor.widgets(doc[0])}
    kinds = [a["type"] for a in editor.annotations(doc[0])]
    return (kinds.count("Ink") == 4 and "Underline" in kinds and fields == {"nombre": "Ana", "nombre_2": "Ana"}
            and style == {"stroke": "#1a4fd6", "fill": "#ffe066", "width": 3.0, "dash": "punteada", "opacity": 0.6})


def _selftest_status():
    import os

    import pymupdf as fitz

    import signing
    import status_icons
    doc = fitz.open()
    doc.new_page()
    base = doc.tobytes()
    firmado = signing.sign_pdf(status_icons.mark_pdf(base, "protegido"), _test_p12(), "x", page=0, view_rect=[300, 700, 540, 770])
    cases = [(base, []), (firmado, ["firmado", "protegido"]), (signing.encrypt_pdf_bytes(base, "x"), ["contrasena"]),
             (status_icons.mark_pdf(base, "censurado"), ["censurado"])]
    return all(status_icons.status(b) == f for b, f in cases) and all(
        os.path.exists(status_icons.icon_path(f)) for _, f in cases)


def _selftest_shapes():
    """Mover una forma no la agranda y los extremos de una flecha se cambian conservando su punta."""
    import pymupdf as fitz

    import editor
    doc = fitz.open()
    doc.new_page()
    editor.add_shape(doc, 0, "rect", [300, 400, 380, 480], width=4)
    editor.add_shape(doc, 0, "arrow", None, points=[[100, 100], [300, 200]], width=3)
    rect, arrow = editor.annotations(doc[0])
    for _ in range(3):
        b = next(a for a in editor.annotations(doc[0]) if a["type"] == "Square")["bbox"]
        editor.move_annotation(doc, 0, rect["xref"], [b[0] + 10, b[1], b[2] + 10, b[3]])
    moved = next(a for a in editor.annotations(doc[0]) if a["type"] == "Square")["bbox"]
    editor.set_line(doc, 0, arrow["xref"], [[100, 100], [100, 300]])
    page = doc[0]
    line = next(a for a in editor.annotations(page) if a["type"] == "Line")
    ends = page.load_annot(line["xref"]).line_ends
    same_size = abs((moved[2] - moved[0]) - (rect["bbox"][2] - rect["bbox"][0])) < 0.5
    return same_size and abs(moved[0] - rect["bbox"][0] - 30) < 0.5 and line["points"] == [[100.0, 100.0], [100.0, 300.0]] and ends[1] != 0


def _selftest_signing(pdf):
    """Firma con un certificado de prueba generado al vuelo y comprueba la firma."""
    import signing
    out = signing.sign_pdf(pdf, _test_p12(), "x", page=0, view_rect=[300, 600, 540, 670], reason="autotest")
    r = signing.verify_pdf(out)
    return bool(r) and r[0]["intact"] and r[0]["valid"]


def _selftest_signed_copy(call, png):
    """Modo rápido con firma en la franja, contraseña y acuse de recibo; después «Comprobar una
    copia» debe reconocerla (huella exacta, rastreo y huella de las zonas ocultas) y validar las
    firmas, también cuando el destinatario ya ha firmado el acuse."""
    import base64
    import io

    import pymupdf as fitz
    from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
    from pyhanko.sign import signers

    import signing
    p12 = _test_p12()
    info = call("open", raw=png, name="dni.png")
    params = {"text": "Solo para {destinatario}", "level": "reforzada", "strike": True, "mark": True, "autohide": True,
              "robust": True, "fingerprint": True, "labels": True, "notice": True, "maxside": "1600", "password": "clave",
              "qr": {"enabled": True, "recipient": "Autotest", "purpose": "prueba", "mode": "vcard", "pos": "auto", "size": 22},
              "hide": {info["id"]: {"0": [{"r": [0.08, 0.3, 0.45, 0.42], "k": "soporte"}, {"r": [0.55, 0.6, 0.9, 0.75], "k": "can"}]}}}
    res = call("wm/export", {"ids": [info["id"]], "params": params, "fmt": "pdf", "sign": {
        "source": "file", "p12": base64.b64encode(p12).decode(), "password": "x", "tsa": "", "ltv": False,
        "ack": True, "place": "band"}})
    ref, data = res["refs"][0], server.RESULTS[res["rid"]][0][1]
    doc = fitz.open("pdf", data)
    ok = bool(doc.needs_pass and doc.authenticate("clave")) and len(list(doc[0].widgets())) == 2
    ok = ok and doc[0].rect.height > max(i["bbox"][3] for i in doc[0].get_image_info()) + 5  # franja fuera de la imagen
    copy = call("open", raw=data, name="copia.pdf")
    r1 = call("wm/check", {"id": copy["id"]})
    ok = ok and r1.get("needs_password") and r1["file"] and r1["file"][0]["ref"] == ref and r1["file"][0]["exact"]
    r2 = call("wm/check", {"id": copy["id"], "password": "clave"})
    names = {m["name"] for f in r2["found"] if f["ref"] == ref for m in f["methods"]}
    ok = ok and {"Huella exacta del archivo", "Huella de las zonas ocultas"} <= names
    ok = ok and any(n.startswith("Rastreo reforzado") for n in names)
    ok = ok and len(r2["signatures"]) == 1 and r2["signatures"][0]["intact"] and r2["signatures"][0]["valid"]
    informe = server.RESULTS[call("wm/report", {"id": copy["id"]})["rid"]][0][1]  # informe en PDF (sin sello: sin red)
    ok = ok and ref in "".join(p.get_text() for p in fitz.open("pdf", informe))
    w = IncrementalPdfFileWriter(io.BytesIO(data))
    w.encrypt("clave")
    acuse = signers.PdfSigner(signers.PdfSignatureMetadata(field_name=signing.ACK_FIELD),
                              signer=signing._load_signer(_test_p12("Destinatario"), "x")).sign_pdf(w).getvalue()
    r3 = call("wm/check", {"id": call("open", raw=acuse, name="acuse.pdf")["id"], "password": "clave"})
    ok = ok and r3["file"] and r3["file"][0]["ref"] == ref and not r3["file"][0]["exact"]
    return bool(ok and len(r3["signatures"]) == 2 and all(x["intact"] and x["valid"] for x in r3["signatures"]))


def selftest():
    import base64
    import json
    import urllib.request

    import pymupdf as fitz

    import core
    url, httpd = server.start()
    base = url.split("/?")[0]

    def call(op, payload=None, raw=None, name=None):
        data = raw if raw is not None else json.dumps(payload or {}).encode()
        req = urllib.request.Request(f"{base}/api/{op}", data=data, method="POST",
                                     headers={"X-Token": server.TOKEN, **({"X-Filename": name} if name else {})})
        with urllib.request.urlopen(req) as r:
            body = r.read()
            return json.loads(body) if r.headers.get_content_type() == "application/json" else body

    doc = fitz.open()
    doc.new_page().insert_text((50, 80), "DNI 12345678Z", fontsize=14)
    info = call("open", raw=doc.tobytes(), name="prueba.pdf")
    checks = {
        "abrir": info["pages"] == [[595.0, 842.0]],
        "marca de agua": call("wm/preview", {"id": info["id"], "n": 0, "params": {"text": "x"}})[:2] == b"\xff\xd8",
        "detección": "DNI / NIE" in call("detect", {"id": info["id"]})["found"],
        "edición": call("edit/state", {"id": info["id"], "n": 0})["spans"][0]["text"] == "DNI 12345678Z",
        "formas: extremos y mover sin crecer": _selftest_shapes(),
        "resaltar texto, estilo de formas y copiar campos": _selftest_markup_objects(),
        "iconos de estado (firmado, contraseña, censurado, protegido)": _selftest_status(),
        "cambiar el tamaño del texto": (call("edit/scale_spans", {"id": info["id"], "n": 0, "indices": [0], "factor": 1.5,
                                                                  "anchor": [50, 60]}) is not None
                                        and call("edit/state", {"id": info["id"], "n": 0})["spans"][0]["size"] == 21.0
                                        and call("edit/undo", {"id": info["id"]}) is not None),
    }
    pix = doc[0].get_pixmap(dpi=200)
    scan = call("open", raw=pix.tobytes("png"), name="scan.png")
    call("ocr", {"id": scan["id"], "n": 0})
    checks["OCR"] = "DNI / NIE" in call("detect", {"id": scan["id"]})["found"]
    checks["firma digital"] = _selftest_signing(doc.tobytes())
    import base64 as _b64
    prueba = call("sign/test", {"source": "file", "p12": _b64.b64encode(_test_p12("Prueba de firma")).decode(), "password": "x"})
    checks["probar mi firma"] = bool(prueba["signature"]["intact"] and prueba["signature"]["valid"]
                                     and prueba["profile"]["subject"] == "Prueba de firma")
    import signing as _signing
    lote_ids = [call("open", raw=doc.tobytes(), name=f"lote{i}.pdf")["id"] for i in range(2)]
    lote = call("sign/batch", {"ids": lote_ids, "place": "margin_last", "source": "file", "password": "x",
                               "p12": _b64.b64encode(_test_p12("Lote")).decode()})
    firmados = server.RESULTS[lote["rid"]]
    checks["firma por lotes"] = len(firmados) == 2 and all(
        len(v := _signing.verify_pdf(b)) == 1 and v[0]["intact"] and v[0]["valid"] for _, b in firmados)
    import protect
    from PIL import Image
    card = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    out = protect.watermark(card, "Solo para prueba", level="maxima",
                            qr={"data": protect.qr_text("A", "B", "0000ABCD")}, mark="0000ABCD")
    checks["protección reforzada + QR + marca invisible"] = protect.detect_mark(out)[0] == "0000ABCD"
    import datetime as _dt
    ayer = (_dt.date.today() - _dt.timedelta(days=1)).strftime("%d/%m/%Y")
    from PIL import ImageDraw as _D
    retrato = Image.new("RGB", (1000, 630), (222, 230, 226))
    _d = _D.Draw(retrato)
    _d.rectangle((60, 120, 300, 440), fill=(170, 180, 200))
    _d.ellipse((120, 170, 240, 330), fill=(224, 172, 140))
    _d.rectangle((150, 320, 210, 380), fill=(224, 172, 140))
    import numpy as _np
    ruido = _np.random.default_rng(5).integers(-25, 25, (630, 1000, 3))  # textura: miles de colores distintos
    retrato = Image.fromarray(_np.clip(_np.asarray(retrato, dtype=int) + ruido, 0, 255).astype(_np.uint8))
    _oculta, _r = protect.obscure_photo(retrato, "pixel")
    _caja = _oculta.crop((int(_r[0] * 1000), int(_r[1] * 630), int(_r[2] * 1000), int(_r[3] * 630))) if _r else None
    checks["foto irreconocible"] = bool(_r and _r[0] < 0.12 and _r[2] > 0.24 and _r[1] < 0.27 and _r[3] > 0.6
                                        and len(_caja.getcolors(100000) or []) <= 7 * 12)  # solo bloques gruesos
    checks["caducidad de la copia"] = ("Válida hasta: 30/10/2099" in protect.qr_payload("vcard", "A", "B", "R", until="30/10/2099")
                                       and protect.until_date("2099-10-30") == "30/10/2099"
                                       and protect.expired(ayer) and not protect.expired("30/10/2099"))
    # reverso de DNI sintético (domicilio y MRZ)
    import idfields
    from PIL import ImageDraw
    back = Image.new("RGB", (1600, 1010), (225, 232, 228))
    dr = ImageDraw.Draw(back)
    import core as _core
    dr.text((80, 60), "DOMICILIO", font=_core.get_font(28), fill=(80, 80, 90))
    dr.text((80, 100), "C. EJEMPLO 12", font=_core.get_font(44), fill=(20, 20, 30))
    for i, l in enumerate(["IDESPCAA123456499999999R<<<<<<", "9003141F3107229ESP<<<<<<<<<<<6"]):
        dr.text((80, 700 + i * 90), l, font=_core.get_font(56), fill=(20, 20, 30))
    # rastreo reforzado y huella, con un historial temporal (no toca el del usuario)
    import tempfile as _tmp
    previo = os.environ.get("DOCGUARD_CONFIG")
    os.environ["DOCGUARD_CONFIG"] = _tmp.mkdtemp(prefix="dg_selftest_")
    try:
        ref = protect.register("autotest", "", "", "")
        zona = [{"r": [0.08, 0.3, 0.45, 0.42], "k": "soporte"}, {"r": [0.55, 0.6, 0.9, 0.75], "k": "can"}]
        prot = protect.watermark(card, "Solo para prueba", level="reforzada", hide=zona, ref=ref, mark=ref, lines=[],
                                 robust=True, fingerprint=True, hide_label="SOLO PARA PRUEBA")
        protect.register_fingerprint(ref, protect.LAST_HIDE)
        ids = protect.identify_robust(prot)
        fps = protect.match_fingerprint(prot)
        checks["rastreo reforzado + huella"] = bool(ids and ids[0][0] == ref and fps and fps[0]["ref"] == ref)
        buf = __import__("io").BytesIO()
        back.save(buf, "PNG")
        checks["copia firmada (franja, contraseña, acuse y comprobación)"] = _selftest_signed_copy(call, buf.getvalue())
        # historial: copia automática en una carpeta (temporal), exportar e importar uniendo huellas
        import json as _json
        import records
        carpeta = _tmp.mkdtemp(prefix="dg_copia_")
        call("registry/backup", {"folder": carpeta})
        ref_h = protect.register("Historial", "prueba", "", "")
        protect.update_registry(ref_h, sha256=["a" * 64])
        copia = _json.load(open(os.path.join(carpeta, "DocGuard_historial.json"), encoding="utf-8"))
        exportado = _json.loads(server.RESULTS[call("registry/export")["rid"]][0][1])
        exportado["entregas"][ref_h]["sha256"] = ["b" * 64]
        imp = call("registry/import", {"id": call("open", raw=_json.dumps(exportado).encode(), name="h.json")["id"]})
        checks["historial: copia, exportar e importar"] = (ref_h in copia["entregas"] and imp["merged"] >= 1
                                                           and set(protect.lookup(ref_h)["sha256"]) == {"a" * 64, "b" * 64})
        records.set_backup_folder("")
        # seguimiento: se envía con un recuadro pendiente y vuelve firmado por otra persona
        contrato = _signing.add_signature_fields(doc.tobytes(), [{"name": "Yo", "page": 0, "rect": [60, 700, 260, 760]},
                                                                 {"name": "Otro", "page": 0, "rect": [330, 700, 530, 760]}])
        c_id = call("open", raw=contrato, name="contrato.pdf")["id"]
        enviado = server.RESULTS[call("sign", {"id": c_id, "source": "file", "password": "x", "field": "Yo", "track": True,
                                               "p12": _b64.b64encode(_test_p12("Yo")).decode()})["rid"]][0][1]
        vuelta = _signing.sign_pdf(enviado, _test_p12("Otro"), "x", field_name="Otro")
        seg = call("track/check", {"id": call("open", raw=vuelta, name="contrato_firmado.pdf")["id"]})
        original = call("track/check", {"id": call("open", raw=contrato, name="contrato.pdf")["id"]})
        checks["seguimiento de envíos a firmar"] = bool(seg["match"] and not seg["pending"] and len(seg["after"]) == 1
                                                        and seg["record"]["estado"] == "completo"
                                                        and not original["match"] and not original.get("mismatch"))
    finally:
        if previo is None:
            os.environ.pop("DOCGUARD_CONFIG", None)
        else:
            os.environ["DOCGUARD_CONFIG"] = previo
    kinds = {it["kind"] for it in idfields.detect(back)["items"]}
    # escáner: una tarjeta clara fotografiada sobre fondo oscuro
    import scan
    from PIL import ImageDraw as _ID
    foto = Image.new("RGB", (1200, 900), (60, 45, 35))
    _ID.Draw(foto).polygon([(250, 200), (950, 160), (1000, 640), (220, 700)], fill=(225, 232, 238))
    q, _c = scan.detect_quad(foto)
    esperado = [(250, 200), (950, 160), (1000, 640), (220, 700)]
    import pdfa
    folio = scan.digitalize([(scan.process(foto, q, "a4", "color", 0, 1200)[0], "a4")], "paginas", ocr=False)
    archivo = pdfa.convert(folio, "Prueba PDF/A")
    firmado = _signing.sign_pdf(archivo, _test_p12(), "x", page=0, view_rect=[350, 760, 560, 820])
    checks["PDF/A-2b (también firmado)"] = not pdfa.problems(archivo) and not pdfa.problems(firmado) and bool(pdfa.problems(folio))
    checks["escáner (bordes y perspectiva)"] = all(abs(x * 1200 - ex) < 15 and abs(y * 900 - ey) < 15
                                                    for (x, y), (ex, ey) in zip(q, esperado))
    import tempfile as _tf
    import convert
    with _tf.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "a.pdf")
        doc.save(src)
        convert.pdf_to_docx(src, os.path.join(tmp, "a.docx"), "reflujo")
        convert.document_to_pdf(os.path.join(tmp, "a.docx"), os.path.join(tmp, "b.pdf"))
        checks["conversión PDF ↔ Word"] = "12345678Z" in fitz.open(os.path.join(tmp, "b.pdf"))[0].get_text()
        import zipfile
        import docx as _docx
        convert.pdf_to_docx(src, os.path.join(tmp, "f.docx"), "fiel")
        wd = _docx.Document(os.path.join(tmp, "f.docx"))
        checks["Word fiel a la página (tamaño y texto)"] = (
            len(wd.sections) == len(doc)
            and all(abs(s.page_width.pt - p.rect.width) < 1 and abs(s.page_height.pt - p.rect.height) < 1
                    for s, p in zip(wd.sections, doc))
            and "12345678Z" in zipfile.ZipFile(os.path.join(tmp, "f.docx")).read("word/document.xml").decode())
    checks["detección DNI/pasaporte"] = {"mrz", "domicilio"} <= kinds
    try:
        import pkcs11  # noqa: F401
        import signing
        signing.pkcs11_modules()
        checks["DNIe / PKCS#11"] = True
    except Exception:
        checks["DNIe / PKCS#11"] = False
    # Quitar marca de agua: el «BORRADOR» en diagonal se va; el texto normal y el vertical se quedan
    wdoc = fitz.open()
    wp = wdoc.new_page()
    wp.insert_text((72, 100), "Texto normal", fontsize=12)
    wp.insert_text((40, 700), "Texto vertical", fontsize=10, rotate=90)
    wp.insert_text((150, 500), "BORRADOR", fontsize=80, color=(.85, .85, .85), morph=(fitz.Point(150, 500), fitz.Matrix(45)))
    winfo = call("open", raw=wdoc.tobytes(), name="marca.pdf")
    wfound = call("watermarks", {"id": winfo["id"]})["found"]
    call("edit/remove_watermarks", {"id": winfo["id"], "n": 0})
    wtext = fitz.open("pdf", server.DOCS[winfo["id"]].pdf_bytes())[0].get_text()
    checks["quitar marca de agua"] = (len(wfound) == 1 and "BORRADOR" not in wtext
                                      and "Texto normal" in wtext and "Texto vertical" in wtext)
    httpd.shutdown()
    for k, v in checks.items():
        print(f"{'OK ' if v else 'FALLO'} {k}")
    return all(checks.values())


_ARG_FAIL = []  # lo que llegó por la línea de órdenes y no se pudo encontrar (se avisa en pantalla)


def _log(msg):
    """Registro de arranque (carpeta de configuración, inicio.log): sirve para ver con qué se abrió DocGuard."""
    try:
        import core
        import time
        p = os.path.join(core.config_dir(), "inicio.log")
        if os.path.exists(p) and os.path.getsize(p) > 100_000:
            os.remove(p)
        with open(p, "a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} pid={os.getpid()} v{server.core.VERSION} {msg}\n")
    except Exception:
        pass


def _clean_arg(a):
    """Quita comillas, convierte file:/// y expande variables (%USERPROFILE%, ~)."""
    a = a.strip().strip('"').strip("'")
    if a.lower().startswith("file:"):
        from urllib.parse import unquote, urlparse
        a = unquote(urlparse(a).path)
        if sys.platform == "win32" and len(a) > 2 and a[0] == "/" and a[2] == ":":
            a = a[1:]
    return os.path.expandvars(os.path.expanduser(a))


def _file_arg():
    """Archivo con el que se ha abierto DocGuard (doble clic, «Abrir con…»), o None.
    Windows parte en varios argumentos una ruta con espacios si la asociación de archivos no la entrecomilla
    («C:\\Mis documentos\\a.pdf» llegaba como dos trozos y DocGuard se abría en Inicio): se vuelven a juntar."""
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    for a in args:
        c = _clean_arg(a)
        if os.path.isfile(c):
            return os.path.abspath(c)
    for i in range(len(args)):
        for j in range(len(args), i + 1, -1):
            c = _clean_arg(" ".join(args[i:j]))
            if os.path.isfile(c):
                return os.path.abspath(c)
    if args:
        _ARG_FAIL.append(" ".join(args))
    return None


def _raise_window(win):
    """Trae la ventana al frente (si estaba minimizada, la restaura) cuando llega un archivo de otra copia."""
    try:
        win.show()
        if sys.platform == "win32":
            import ctypes
            hwnd = int(win.native.Handle.ToInt64())
            u32 = ctypes.windll.user32
            if u32.IsIconic(hwnd):
                u32.ShowWindow(hwnd, 9)  # SW_RESTORE
            u32.SetForegroundWindow(hwnd)
    except Exception:
        pass


def _load_doc(path):
    """Carga el archivo en el servidor (como «Abrir…») y devuelve su información."""
    import secrets
    with open(path, "rb") as f:
        data = f.read()
    with server.LOCK:
        did = secrets.token_urlsafe(8)
        server.DOCS[did] = server.Doc(os.path.basename(path), data)
        info = server.DOCS[did].info(did)
    server._remember(os.path.abspath(path))
    return info


def _open_in_window(win, path):
    """Carga el archivo como «Abrir…» y lo muestra en el Visor PDF, con la hoja entera (cuando la interfaz ya está lista)."""
    import json
    import secrets
    try:
        import core
        if core.ext_of(path) in core.OFFICE_EXTS | {".doc", ".rtf", ".odt", ".txt", ".html", ".htm"}:
            # «Enviar a → DocGuard» con un documento de Word: se convierte a PDF y se abre ese
            import tempfile

            import convert
            pdf = os.path.join(tempfile.mkdtemp(prefix="docguard_word_"), os.path.splitext(os.path.basename(path))[0] + ".pdf")
            win.evaluate_js("toast('Convirtiendo a PDF…', '', [], 4000);")
            convert.document_to_pdf(path, pdf)
            path = pdf
        info = _load_doc(path)
        _raise_window(win)
        win.evaluate_js(f"showTool('library'); Library.openDoc({json.dumps(info)});")
    except Exception as ex:
        win.evaluate_js(f"toast({json.dumps('No se pudo abrir ' + os.path.basename(path) + ': ' + str(ex))}, 'err');")


def _mac_open_files(win, loaded):
    """macOS no pasa los archivos por la línea de órdenes: los envía a la aplicación (doble clic,
    «Abrir con…», arrastrar al icono), también cuando ya está abierta. Se atienden aquí."""
    import threading

    import objc
    from webview.platforms import cocoa
    pending = []

    def handle(path):
        if loaded["ok"]:  # evaluate_js no puede esperar en el hilo principal
            threading.Thread(target=_open_in_window, args=(win, path), daemon=True).start()
        else:
            pending.append(path)

    def application_openFiles_(self, app, filenames):
        for f in filenames:
            if os.path.isfile(str(f)):
                handle(str(f))
        app.replyToOpenOrPrint_(0)

    objc.classAddMethods(cocoa.BrowserView.AppDelegate, [
        objc.selector(application_openFiles_, selector=b"application:openFiles:", signature=b"v@:@@")])
    return pending


def main():
    if "--escucha" in sys.argv:  # proceso pequeño que atiende el botón «Exportar a DocGuard» de Word
        import integracion
        integracion.run_listener()
        return
    if "--selftest" in sys.argv:
        if sys.platform == "win32":
            # En Windows la salida suele ser cp1252 (fallaba al imprimir «↔») y el ejecutable se quedaba
            # colgado al salir (en GitHub Actions, hasta el límite de 6 h): UTF-8 y salida inmediata.
            for s in (sys.stdout, sys.stderr):
                try:
                    s.reconfigure(encoding="utf-8", errors="replace")
                except Exception:
                    pass
            try:
                ok = selftest()
            except Exception:
                import traceback
                traceback.print_exc()
                ok = False
            for s in (sys.stdout, sys.stderr):
                try:
                    s.flush()
                except Exception:
                    pass
            os._exit(0 if ok else 1)
        sys.exit(0 if selftest() else 1)
    path = _file_arg()
    _log(f"inicio argv={sys.argv[1:]} archivo={path} sin_encontrar={_ARG_FAIL}")
    if path and "--browser" not in sys.argv and "--nuevo" not in sys.argv:
        try:  # ya hay un DocGuard abierto: el archivo se abre ahí (como hace Word) en vez de lanzar otra copia
            import integracion
            if integracion.deliver_to_running(path):
                _log("entregado a la copia abierta")
                return
        except Exception as ex:
            _log(f"no se pudo entregar: {ex!r}")
    url, httpd = server.start()
    if "--browser" not in sys.argv:
        try:
            if sys.platform == "win32":
                # WebView2 a veces deja la ventana con un fotograma congelado (sin iconos y sin responder):
                # sin GPU no ocurre, y las páginas ya se dibujan en Python, así que no se pierde fluidez.
                os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu")
            import webview
            from webview.menu import Menu, MenuAction, MenuSeparator
            global APP_URL
            APP_URL = url
            first_url = None
            if path and sys.platform != "darwin":
                # Abierto con un PDF o una imagen: se carga ya y la interfaz arranca directamente en el
                # Visor con él (sin pasar por Inicio ni esperar a que termine de cargar la página).
                import core
                if core.ext_of(path) not in core.OFFICE_EXTS | {".doc", ".rtf", ".odt", ".txt", ".html", ".htm"}:
                    try:
                        first_url = f"{url}&open={_load_doc(path)['id']}"
                        path = None
                    except Exception:
                        first_url = None  # si falla, se intenta como siempre al cargar (y se avisa)
            win = make_window(maximized=True, url=first_url)
            if _ARG_FAIL:
                import json as _json
                bad = _json.dumps("No se encontró el archivo con el que se abrió DocGuard: " + _ARG_FAIL[0])

                def warn():
                    win.events.loaded -= warn
                    win.evaluate_js(f"toast({bad}, 'err', [], 9000);")
                win.events.loaded += warn
            import integracion
            server.EXTERNAL_OPEN = lambda p: _open_in_window(win, p)
            try:
                integracion.announce_open(url)
            except Exception:
                pass  # la principal se abre maximizada; las de «+ Ventana», en cascada
            try:
                import updater
                updater.register_instance()
                updater.start_watcher()
            except Exception:
                pass
            import threading
            threading.Thread(target=_windows_icons, daemon=True).start()
            threading.Thread(target=_integration_startup, daemon=True).start()
            if sys.platform == "darwin":
                loaded = {"ok": False}
                pending = _mac_open_files(win, loaded)
                if path:
                    pending.append(path)

                def open_pending():
                    win.events.loaded -= open_pending
                    loaded["ok"] = True
                    for p in dict.fromkeys(pending):
                        _open_in_window(win, p)
                win.events.loaded += open_pending
            elif path:
                def open_file():
                    win.events.loaded -= open_file  # solo la primera vez que carga la interfaz
                    _open_in_window(win, path)
                win.events.loaded += open_file
            # En Mac el menú «Ventana» va en la barra de menús del sistema; en Windows ocuparía una fila
            # entera de la ventana y repite lo que ya está en el menú «⋯» de DocGuard, así que no se pone.
            menu = [Menu("Ventana", [
                MenuAction("Nueva ventana", new_window), MenuSeparator(),
                MenuAction("Organizar en mosaico", lambda: arrange("mosaico")),
                MenuAction("Organizar en cascada", lambda: arrange("cascada"))])] if sys.platform == "darwin" else []
            webview.start(menu=menu)
            integracion.announce_closed()
            import updater  # si se descargó una versión nueva y se cerró sin reiniciar, se instala ahora
            updater.unregister_instance()
            if updater.STATE.get("new") and not updater.STATE.get("applied"):
                try:
                    updater.close_others()
                except Exception:
                    pass
                updater.apply_on_exit(reopen=False)  # se cerró a propósito: se instala sin volver a abrirlo
            return
        except Exception as ex:  # sin ventana nativa: se usa el navegador
            print("Ventana nativa no disponible, se abre el navegador:", ex)
    webbrowser.open(url)
    print("DocGuard funcionando en", url, "(Ctrl+C para salir)")
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        httpd.shutdown()


if __name__ == "__main__":
    main()

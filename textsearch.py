"""Búsqueda de texto con modos: frase exacta, alguna de las palabras o todas las palabras.

Trabaja sobre las palabras de cada página (el texto del PDF o, en escaneos, el del OCR), así que sirve igual
para varios documentos a la vez y para uno solo. Por defecto no distingue mayúsculas ni acentos."""

import re
import unicodedata

MODES = ("phrase", "any", "all")


def _norm(s, case=False, accents=False):
    if not case:
        s = s.casefold()
    if not accents:
        s = "".join(c for c in unicodedata.normalize("NFD", s) if not unicodedata.combining(c))
    return s


def _token(w, case, accents):
    """Palabra normalizada y sin signos de puntuación en los extremos («Ley,» → «ley»)."""
    return re.sub(r"^\W+|\W+$", "", _norm(w, case, accents))


def query_tokens(query, case=False, accents=False):
    return [t for t in (_token(w, case, accents) for w in query.split()) if t]


def _match_word(word, term, whole):
    return word == term if whole else term in word


def find_hits(words, query, mode="phrase", whole=False, case=False, accents=False):
    """Coincidencias en una página. `words` = [(rect, texto)] en orden de lectura.
    Devuelve una lista de coincidencias, cada una con los índices de las palabras que la forman
    (en «frase», las palabras seguidas; en «alguna» y «todas», cada palabra encontrada por separado).
    En «todas» solo hay resultados si TODAS las palabras aparecen en la página."""
    toks = query_tokens(query, case, accents)
    if not toks or not words:
        return []
    nw = [_token(t, case, accents) for _, t in words]
    if mode == "phrase":
        k, hits = len(toks), []
        for i in range(len(nw) - k + 1):
            ok = True
            for j, t in enumerate(toks):
                w = nw[i + j]
                if whole or 0 < j < k - 1:
                    good = w == t
                elif k == 1:
                    good = t in w
                elif j == 0:  # la frase puede empezar en mitad de una palabra…
                    good = w.endswith(t)
                else:         # …y acabar en mitad de otra
                    good = w.startswith(t)
                if not good:
                    ok = False
                    break
            if ok:
                hits.append(list(range(i, i + k)))
        return hits
    uniq = list(dict.fromkeys(toks))
    found = {t: [i for i, w in enumerate(nw) if w and _match_word(w, t, whole)] for t in uniq}
    if mode == "all" and any(not v for v in found.values()):
        return []
    idx = sorted({i for v in found.values() for i in v})
    return [[i] for i in idx]


def _line_rects(words, hit):
    """Recuadros de una coincidencia: uno por línea (las palabras de la misma línea se unen)."""
    out = []
    for i in hit:
        r = words[i][0]
        if out:
            last = out[-1]
            if abs((last.y0 + last.y1) / 2 - (r.y0 + r.y1) / 2) < 0.6 * max(r.height, 1) and r.x0 >= last.x0 - 2:
                out[-1] = last | r
                continue
        out.append(type(r)(r))
    return out


def snippet(words, hits, before=8, after=14):
    """Fragmento de texto alrededor de la primera coincidencia; las palabras encontradas van entre \\x01 y \\x02."""
    if not hits:
        return ""
    first = hits[0][0]
    a, b = max(0, first - before), min(len(words), hits[0][-1] + after + 1)
    marked = {i for h in hits for i in h}
    parts = [(f"\x01{words[i][1]}\x02" if i in marked else words[i][1]) for i in range(a, b)]
    return ("… " if a else "") + " ".join(parts) + (" …" if b < len(words) else "")


def search_page(words, query, to_view=None, **opts):
    """{'rects', 'snippet', 'count'} de una página o None si no hay coincidencias."""
    hits = find_hits(words, query, **opts)
    if not hits:
        return None
    rects = [r for h in hits for r in _line_rects(words, h)]
    if to_view:
        rects = [to_view(r) for r in rects]
    else:
        rects = [[r.x0, r.y0, r.x1, r.y1] for r in rects]
    return {"rects": rects, "snippet": snippet(words, hits), "count": len(hits)}

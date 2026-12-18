from backend.embedded_fonts import _page_mapping
from backend.unicode_recovery import _numbers, _recover_clusters, text_blocks


def test_number_order_follows_geometry_within_rtl_span():
    def chars(value, step):
        return [{"c": c, "origin": (step * i, 10)} for i, c in enumerate(value)]

    assert _numbers(chars("١٢:٣٤", 1)) == "١٢:٣٤"
    assert _numbers(chars("٤٣:٢١", -1)) == "١٢:٣٤"
    assert _numbers(chars("٤٣٢٬١", -1)) == "١٬٢٣٤"
    assert _numbers(chars("2026", -1)) == "2026"


def test_unmapped_glyph_in_combining_cluster_is_not_a_literal_cid():
    assert _recover_clusters("কি�তাব") == "কিতাব"
    assert _recover_clusters("जनवरी�") == "जनवरी"
    assert _recover_clusters("A�B � ক�খ") == "A�B � ক�খ"


def test_sparse_cid_is_not_an_index_into_the_subset():
    class Page:
        number = 2

    traces = {2: {"Subset": {ord("山"): 513, ord("水"): 720}}}
    result = _page_mapping({"Subset"}, [Page()], traces,
                           [".notdef", "cid00513", "cid00720"], cid_keyed=True)
    assert result == {ord("山"): "cid00513", ord("水"): "cid00720"}


def test_rtl_trace_is_reassembled_once_across_fragmented_lines():
    class Page:
        parent = None

        def get_texttrace(self):
            return [{"font": "Example", "dir": (1, 0), "bbox": (0, 0, 15, 12),
                     "chars": [(ord(c), i+1, (i, 5), ()) for i, c in enumerate("مل�ق")]}]

        def get_text(self, kind, flags):
            return {"blocks": [{"lines": [{"spans": [{"font": "Example", "chars": [
                {"c": c, "origin": (i, 5)}]}]} for i, c in enumerate("مل�ق")]}]}

        def get_xobjects(self):
            return []

    lines = text_blocks(Page())[0]["lines"]
    assert "".join(s["text"] for line in lines for s in line["spans"]) == "قلم"
    assert lines[0]["needs_review"]


def test_text_api_never_turns_unmapped_cid_into_a_control_character():
    import pymupdf as fitz
    from backend.pdf_service import extract_text_lines

    # Generate a subset-like mapping with an unmapped companion glyph.
    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((30, 60), "ABC", fontname="china-s")
        xref = page.get_fonts()[0][0]
        cmap = doc.get_new_xref()
        doc.update_object(cmap, "<<>>")
        doc.update_stream(cmap, b"""begincmap
        1 begincodespacerange <0000> <FFFF> endcodespacerange
        2 beginbfchar <0041> <099509BF> <0043> <09A4> endbfchar
        endcmap""")
        doc.xref_set_key(xref, "ToUnicode", f"{cmap} 0 R")
        raw = doc.tobytes()
    line, = extract_text_lines(raw)["pages"][0]["lines"]
    assert line["text"] == "কিত"
    assert line["needs_review"]

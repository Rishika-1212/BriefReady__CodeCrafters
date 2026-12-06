"""Deterministic pre-pass: sentence offsets, vague-language flags, baseline entities."""

from briefready_ai.preprocessor import preprocess

TEXT = (
    "We need a modern, user-friendly online store. It must be fast and scalable!\n"
    "Budget: Rs 50,000. Launch in 3 weeks, ideally by 15 March 2027, ASAP if possible.\n"
    "- 20 products\n- Razorpay checkout"
)


def test_original_text_is_preserved_exactly():
    pre = preprocess(TEXT)
    assert pre.text is TEXT or pre.text == TEXT


def test_every_sentence_maps_to_exact_offsets():
    pre = preprocess(TEXT)
    assert len(pre.sentences) >= 5
    for s in pre.sentences:
        assert TEXT[s.start_char:s.end_char] == s.text
        assert s.text == s.text.strip()
    # ordered and non-overlapping
    for a, b in zip(pre.sentences, pre.sentences[1:]):
        assert a.end_char <= b.start_char


def test_bullet_lines_without_full_stops_become_separate_sentences():
    pre = preprocess(TEXT)
    texts = [s.text for s in pre.sentences]
    assert "- 20 products" in texts and "- Razorpay checkout" in texts


def test_vague_terms_are_flagged_with_exact_offsets():
    pre = preprocess(TEXT)
    found = {v.matched_text.lower() for v in pre.vague_flags}
    assert {"modern", "user-friendly", "fast", "scalable", "asap"} <= found
    for v in pre.vague_flags:
        assert TEXT[v.start_char:v.end_char] == v.matched_text
        s = pre.sentences[v.sentence_index]
        assert s.start_char <= v.start_char and v.end_char <= s.end_char


def test_vague_flags_do_not_fire_inside_other_words():
    pre = preprocess("The bestseller page, a fastener catalogue and a cleanup script.")
    assert pre.vague_flags == []


def test_vague_terms_carry_a_kind_and_reason():
    pre = preprocess("Make it clean and launch soon.")
    kinds = {v.term: v.kind for v in pre.vague_flags}
    assert kinds["clean"] == "aesthetic" and kinds["soon"] == "timeline"
    assert all(v.reason for v in pre.vague_flags)


def test_money_date_and_cardinal_entities_are_extracted():
    pre = preprocess(TEXT)
    by_label = {}
    for e in pre.entities:
        by_label.setdefault(e.label, []).append(e.text)
        assert TEXT[e.start_char:e.end_char] == e.text
    assert "Rs 50,000" in by_label["MONEY"]
    assert "3 weeks" in by_label["DATE"]
    assert any("15 March 2027" in d for d in by_label["DATE"])
    assert "20" in by_label["CARDINAL"]


def test_money_variants():
    for amount in ["$5,000", "₹50,000", "5 lakh", "2.5 lakhs", "500 USD", "10k rupees"]:
        pre = preprocess(f"Our budget is {amount} in total.")
        money = [e.text for e in pre.entities if e.label == "MONEY"]
        assert money and amount.replace(" in total", "") in money[0], (amount, pre.entities)


def test_entities_never_overlap_and_money_digits_are_not_also_cardinals():
    pre = preprocess("Budget Rs 50,000 in 3 weeks.")
    spans = sorted((e.start_char, e.end_char) for e in pre.entities)
    for (s1, e1), (s2, e2) in zip(spans, spans[1:]):
        assert e1 <= s2
    assert not [e for e in pre.entities if e.label == "CARDINAL" and e.text in {"50", "000", "50,000"}]


def test_time_entities():
    pre = preprocess("Call me at 5 pm or 17:30 tomorrow.")
    labels = {e.text: e.label for e in pre.entities}
    assert labels.get("5 pm") == "TIME" and labels.get("17:30") == "TIME" and labels.get("tomorrow") == "DATE"


def test_helper_queries_by_range():
    pre = preprocess(TEXT)
    start = TEXT.index("Budget")
    end = TEXT.index("Launch")
    assert [e.text for e in pre.entities_in(start, end, {"MONEY"})] == ["Rs 50,000"]
    assert not pre.entities_in(start, end, {"TIME"})
    assert pre.vague_in(0, TEXT.index("."))


def test_empty_and_whitespace_input():
    for text in ["", "   \n  "]:
        pre = preprocess(text)
        assert pre.sentences == [] and pre.vague_flags == [] and pre.entities == []


def test_unicode_offsets_stay_exact():
    text = "Café menu \U0001F600 needs a modern look. Budget ₹5,000."
    pre = preprocess(text)
    for v in pre.vague_flags:
        assert text[v.start_char:v.end_char] == v.matched_text
    assert any(e.label == "MONEY" and e.text == "₹5,000" for e in pre.entities)

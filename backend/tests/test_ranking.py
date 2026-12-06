import math
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from uuid import uuid4

import pytest

from app.core.ai_client import to_vector_literal, validate_embedding, AIEngineError
from app.modules.search.service import (
    Candidate, completion_rate, rank_candidates, rating_adj, recency, score_candidate, weighted_score,
)

NOW = datetime(2026, 12, 6, tzinfo=timezone.utc)


def cand(*, cosine=0.8, reviews=10, rating_sum=45.0, accepted=10, completed=9, days=0.0, skills=("react", "fastapi"), mt="hard_skill"):
    return Candidate(
        user_id=uuid4(), display_name="x", headline="", skills=list(skills), min_project_budget=Decimal(100), max_project_budget=None,
        rating_sum=rating_sum, review_count=reviews, accepted_count=accepted, completed_count=completed,
        last_active_at=NOW - timedelta(days=days), cosine=cosine, match_type=mt,
    )


# ---------------------------------------------------------------------- formulas (exact spec)
def test_rating_adj_formula():
    # ((5*4.0 + rating_sum) / (5 + n) - 1) / 4
    assert rating_adj(0, 0) == pytest.approx(0.75)                       # unreviewed => prior mean 4.0 => 0.75
    assert rating_adj(25, 5) == pytest.approx(((20 + 25) / 10 - 1) / 4)  # five 5-star reviews = 0.875
    assert rating_adj(5, 5) == pytest.approx(((20 + 5) / 10 - 1) / 4)    # five 1-star reviews = 0.375
    assert rating_adj(1000, 200) == pytest.approx(((20 + 1000) / 205 - 1) / 4)


def test_rating_adj_is_bayesian_smoothed():
    one_perfect = rating_adj(5, 1)
    fifty_perfect = rating_adj(250, 50)
    assert one_perfect < fifty_perfect < 1.0   # a single 5-star must not beat a long track record


def test_rating_adj_bounds():
    assert 0 <= rating_adj(5, 1) <= 1 and 0 <= rating_adj(1000, 200) <= 1


def test_completion_rate_formula():
    assert completion_rate(0, 0) == pytest.approx(0.5)
    assert completion_rate(9, 10) == pytest.approx(10 / 12)
    assert completion_rate(10, 10) == pytest.approx(11 / 12)
    assert completion_rate(0, 10) == pytest.approx(1 / 12)


def test_recency_formula():
    assert recency(NOW, NOW) == pytest.approx(1.0)
    assert recency(NOW - timedelta(days=30), NOW) == pytest.approx(math.exp(-1))
    assert recency(NOW - timedelta(days=60), NOW) == pytest.approx(math.exp(-2))
    assert recency(NOW + timedelta(days=5), NOW) == pytest.approx(1.0)    # clock skew never exceeds 1
    assert recency(None, NOW) == 0.0
    assert recency(datetime(2026, 11, 6), NOW) == pytest.approx(math.exp(-30 / 30))  # naive dt treated as UTC


def test_weighted_score_weights():
    assert weighted_score(1, 1, 1, 1) == pytest.approx(1.0)
    assert weighted_score(1, 0, 0, 0) == pytest.approx(0.50)
    assert weighted_score(0, 1, 0, 0) == pytest.approx(0.25)
    assert weighted_score(0, 0, 1, 0) == pytest.approx(0.15)
    assert weighted_score(0, 0, 0, 1) == pytest.approx(0.10)


def test_score_candidate_components_match_formulas():
    c = cand(cosine=0.82, reviews=4, rating_sum=18, accepted=6, completed=5, days=15)
    s = score_candidate(c, ["react", "fastapi", "go"], NOW)
    assert s.relevance == pytest.approx(0.82)
    assert s.rating_adj == pytest.approx(((20 + 18) / 9 - 1) / 4)
    assert s.completion_rate == pytest.approx(6 / 8)
    assert s.recency == pytest.approx(math.exp(-0.5))
    assert s.score == pytest.approx(0.5 * s.relevance + 0.25 * s.rating_adj + 0.15 * s.completion_rate + 0.10 * s.recency)
    assert s.matched_skills == ["react", "fastapi"]


def test_relevance_clamped_and_skill_overlap_fallback():
    assert score_candidate(cand(cosine=1.3), ["react"], NOW).relevance == 1.0
    assert score_candidate(cand(cosine=-0.2), ["react"], NOW).relevance == 0.0
    no_vec = score_candidate(cand(cosine=None, skills=("react", "go")), ["react", "go", "rust", "sql"], NOW)
    assert no_vec.relevance == pytest.approx(0.5 * 2 / 4)   # capped at 0.5 so it can never mimic a strong semantic match


def test_new_talent_eligibility_boundaries():
    mk = lambda reviews, cos: score_candidate(cand(reviews=reviews, rating_sum=0, cosine=cos), ["react"], NOW)  # noqa: E731
    assert mk(0, 0.65).is_new_talent and mk(2, 0.9).is_new_talent
    assert not mk(3, 0.9).is_new_talent          # review_count < 3 is strict
    assert not mk(0, 0.6499).is_new_talent       # relevance >= 0.65 is inclusive
    assert mk(2, 0.65).is_new_talent


# ---------------------------------------------------------------------- reserved slots
def _pool(n_veterans=14, n_new=3):
    veterans = [cand(cosine=0.95 - i * 0.02, reviews=20, rating_sum=90, accepted=20, completed=19) for i in range(n_veterans)]
    newbies = [cand(cosine=0.70 + i * 0.01, reviews=0, rating_sum=0, accepted=0, completed=0, days=3) for i in range(n_new)]
    return veterans, newbies


def test_slots_4_and_8_hold_best_new_talent():
    veterans, newbies = _pool()
    ranked = rank_candidates(veterans + newbies, ["react"], limit=10, now=NOW)
    assert len(ranked) == 10
    for pos in (3, 7):
        assert ranked[pos].is_new_talent_slot and ranked[pos].candidate.review_count < 3 and ranked[pos].relevance >= 0.65
    # best new first: the highest-scoring newbie holds position 4, the next holds position 8
    new_sorted = sorted((s for s in ranked if s.is_new_talent_slot), key=lambda s: -s.score)
    assert ranked[3].candidate.user_id == new_sorted[0].candidate.user_id
    assert ranked[7].candidate.user_id == new_sorted[1].candidate.user_id
    assert sum(s.is_new_talent_slot for s in ranked) == 2
    assert len({s.candidate.user_id for s in ranked}) == 10   # nobody duplicated


def test_non_slot_positions_keep_score_order():
    veterans, newbies = _pool()
    ranked = rank_candidates(veterans + newbies, ["react"], limit=10, now=NOW)
    organic = [s.score for i, s in enumerate(ranked) if i not in (3, 7)]
    assert organic == sorted(organic, reverse=True)


def test_slot_only_filled_with_eligible_new_talent():
    veterans, _ = _pool(12, 0)
    low_rel_new = cand(cosine=0.5, reviews=0, rating_sum=0, accepted=0, completed=0)   # relevance < 0.65 -> ineligible
    ranked = rank_candidates(veterans + [low_rel_new], ["react"], limit=10, now=NOW)
    assert not any(s.is_new_talent_slot for s in ranked)


def test_one_eligible_newcomer_fills_only_first_slot():
    veterans, newbies = _pool(12, 1)
    ranked = rank_candidates(veterans + newbies, ["react"], limit=10, now=NOW)
    assert [s.is_new_talent_slot for s in ranked] == [False, False, False, True, False, False, False, False, False, False]


def test_new_talent_already_ranked_high_is_not_demoted():
    star = cand(cosine=0.99, reviews=0, rating_sum=0, accepted=0, completed=0, days=0)   # new AND organically #1
    veterans = [cand(cosine=0.60 - i * 0.01, reviews=20, rating_sum=90, accepted=20, completed=19) for i in range(12)]
    _, newbies = _pool(0, 2)
    ranked = rank_candidates(veterans + newbies + [star], ["react"], limit=10, now=NOW)
    assert max(ranked, key=lambda s: s.score).candidate.user_id == star.user_id        # premise: star is the top scorer
    assert ranked[0].candidate.user_id == star.user_id and not ranked[0].is_new_talent_slot
    assert ranked[3].is_new_talent_slot and ranked[7].is_new_talent_slot
    assert star.user_id not in {ranked[3].candidate.user_id, ranked[7].candidate.user_id}   # slots go to the *next* new talents


def test_small_result_sets_and_limits():
    veterans, newbies = _pool(2, 2)                      # only 4 candidates: slot 3 exists, slot 7 does not
    ranked = rank_candidates(veterans + newbies, ["react"], limit=10, now=NOW)
    assert len(ranked) == 4 and ranked[3].is_new_talent_slot
    assert len(rank_candidates(veterans + newbies, ["react"], limit=3, now=NOW)) == 3
    assert not any(s.is_new_talent_slot for s in rank_candidates(veterans + newbies, ["react"], limit=3, now=NOW))
    assert rank_candidates([], ["react"], limit=10, now=NOW) == []
    only3 = rank_candidates(veterans + newbies[:1], ["react"], limit=10, now=NOW)
    assert len(only3) == 3 and not any(s.is_new_talent_slot for s in only3)   # slot 3 unreachable with 3 results


def test_slots_apply_within_top_10_only():
    veterans, newbies = _pool(20, 5)
    ranked = rank_candidates(veterans + newbies, ["react"], limit=15, now=NOW)
    assert [i for i, s in enumerate(ranked) if s.is_new_talent_slot] == [3, 7]


def test_semantic_fallback_candidates_below_threshold_are_dropped():
    good = cand(cosine=0.6, mt="semantic_fallback")
    junk = cand(cosine=0.2, mt="semantic_fallback")
    hard = cand(cosine=0.2, mt="hard_skill")           # hard matches are never dropped by relevance
    ranked = rank_candidates([good, junk, hard], ["react"], limit=10, now=NOW)
    ids = {s.candidate.user_id for s in ranked}
    assert good.user_id in ids and hard.user_id in ids and junk.user_id not in ids


# ---------------------------------------------------------------------- vector helpers
def test_vector_literal_and_validation():
    assert to_vector_literal([0.5, -1, 0.25]) == "[0.5,-1,0.25]"
    assert validate_embedding([0.1, 0.2], dim=2) == [0.1, 0.2]
    with pytest.raises(AIEngineError):
        validate_embedding([0.1], dim=2)
    with pytest.raises(AIEngineError):
        validate_embedding([float("nan"), 0.0], dim=2)

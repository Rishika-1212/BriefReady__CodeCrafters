import itertools
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.modules.tickets.schemas import TicketStatus as S
from app.modules.tickets.service import (
    MANUAL_TRANSITION_ROLES, TRANSITIONS, IllegalTransitionError, allowed_targets, assert_transition, can_transition,
)

LEGAL = {(a, b) for a, targets in TRANSITIONS.items() for b in targets}
ALL_PAIRS = list(itertools.product(S, S))


def test_happy_path_is_legal():
    path = [S.DRAFT, S.OPEN, S.ASSIGNED, S.IN_PROGRESS, S.DELIVERED, S.COMPLETED]
    for a, b in zip(path, path[1:]):
        assert_transition(a, b)  # must not raise


@pytest.mark.parametrize("current,target", sorted(LEGAL, key=str))
def test_every_declared_transition_is_accepted(current, target):
    assert can_transition(current, target)
    assert_transition(current, target)


@pytest.mark.parametrize("current,target", [p for p in ALL_PAIRS if p not in LEGAL])
def test_every_other_pair_is_rejected(current, target):
    assert not can_transition(current, target)
    with pytest.raises(IllegalTransitionError):
        assert_transition(current, target)


@pytest.mark.parametrize("bad", [(S.DRAFT, S.COMPLETED), (S.OPEN, S.DELIVERED), (S.DRAFT, S.IN_PROGRESS), (S.COMPLETED, S.OPEN),
                                 (S.OPEN, S.DRAFT), (S.IN_PROGRESS, S.OPEN)])
def test_specific_illegal_jumps(bad):
    with pytest.raises(IllegalTransitionError):
        assert_transition(*bad)


@pytest.mark.parametrize("terminal", [S.COMPLETED, S.CANCELLED])
def test_terminal_states_have_no_exits(terminal):
    assert allowed_targets(terminal) == frozenset()


def test_same_state_is_not_a_transition():
    for s in S:
        assert not can_transition(s, s)


def test_strings_and_unknown_values():
    assert can_transition("draft", "open")
    assert not can_transition("draft", "nonsense")
    assert not can_transition("nonsense", "open")
    with pytest.raises(IllegalTransitionError):
        assert_transition("open", "nonsense")


def test_cancel_and_dispute_reachable_only_where_sensible():
    assert can_transition(S.OPEN, S.CANCELLED) and not can_transition(S.DELIVERED, S.CANCELLED)
    assert can_transition(S.IN_PROGRESS, S.DISPUTED) and not can_transition(S.DRAFT, S.DISPUTED)


def test_manual_rules_only_reference_legal_transitions():
    assert set(MANUAL_TRANSITION_ROLES) <= LEGAL
    # system-managed transitions must NOT be manually triggerable
    for system in [(S.DRAFT, S.OPEN), (S.OPEN, S.ASSIGNED), (S.IN_PROGRESS, S.DELIVERED), (S.DELIVERED, S.COMPLETED)]:
        assert system not in MANUAL_TRANSITION_ROLES


def test_python_table_matches_sql_trigger_function():
    """The DB trigger (defence in depth) and the Python table must never drift apart."""
    sql = (Path(__file__).resolve().parents[2] / "supabase" / "migrations" / "002_tickets_and_proposals.sql").read_text()
    body = sql[sql.index("create or replace function public.ticket_transition_allowed"):]
    body = body[: body.index("$$;")]
    sql_pairs = {(S(a), S(b)) for a, b in re.findall(r"\('(\w+)',\s*'(\w+)'\)", body)}
    assert sql_pairs == LEGAL


def test_http_400_on_illegal_transition():
    from app.main import create_app

    app = create_app()

    @app.get("/_boom")
    async def boom():
        assert_transition(S.DRAFT, S.COMPLETED)

    r = TestClient(app).get("/_boom")
    assert r.status_code == 400
    body = r.json()
    assert body["code"] == "illegal_transition" and body["current"] == "draft" and body["target"] == "completed"

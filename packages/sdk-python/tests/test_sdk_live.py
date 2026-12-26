from __future__ import annotations

import json
import pathlib
import subprocess
import uuid
import pytest

from handrail import (
    AsyncHandrailClient,
    CreateAgentRunRequest,
    CreateDelegationRequest,
    CreateProposalRequest,
    HandrailApiError,
    HandrailClient,
)

TESTS_DIR = pathlib.Path(__file__).resolve().parent


@pytest.fixture(scope="module")
def live_control_plane():
    proc = subprocess.Popen(
        ["node", str(TESTS_DIR / "live_test_server.mjs")],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    line = proc.stdout.readline().strip()
    if not line:
        stderr = proc.stderr.read() if proc.stderr else ""
        proc.kill()
        raise RuntimeError(f"Failed to start live Fastify Control Plane: {stderr}")
    info = json.loads(line)
    try:
        yield info
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_sync_client_full_lifecycle_against_live_control_plane(live_control_plane):
    url = live_control_plane["url"]
    token_a = live_control_plane["tenantAToken"]
    token_b = live_control_plane["tenantBToken"]

    with HandrailClient(url, token_a, trust_env=False) as client_a, HandrailClient(
        url, token_b, trust_env=False
    ) as client_b:
        actions = client_a.list_allowed_actions("staging")
        assert any(a.action == "customer.set_support_tier" for a in actions)

        idem_key = f"py-sync-{uuid.uuid4()}"
        req = CreateProposalRequest(
            action_name="customer.set_support_tier",
            action_version=1,
            environment="staging",
            parameters={"customer_id": "cus_101", "support_tier": "priority"},
            reason="Python SDK sync verification",
            mode="shadow",
        )
        first = client_a.propose_change(req, idempotency_key=idem_key)
        assert first.duplicate is False
        assert first.status == "PROPOSED"

        replay = client_a.propose_change(req, idempotency_key=idem_key)
        assert replay.duplicate is True
        assert replay.proposal_id == first.proposal_id

        # Divergent payload on same Idempotency-Key -> 409 IDEMPOTENCY_CONFLICT
        with pytest.raises(HandrailApiError) as conflict_exc:
            client_a.propose_change(
                CreateProposalRequest(
                    action_name="customer.set_support_tier",
                    action_version=1,
                    environment="staging",
                    parameters={"customer_id": "cus_101", "support_tier": "standard"},
                    reason="Divergent payload",
                    mode="shadow",
                ),
                idempotency_key=idem_key,
            )
        assert conflict_exc.value.status_code == 409
        assert conflict_exc.value.code == "IDEMPOTENCY_CONFLICT"

        # Cross-tenant isolation -> 404 NOT_FOUND
        with pytest.raises(HandrailApiError) as iso_exc:
            client_b.get_change_status(first.proposal_id)
        assert iso_exc.value.status_code == 404
        assert iso_exc.value.code == "NOT_FOUND"

        # Cursor-paginated events + valid hash chain
        ev_page = client_a.get_proposal_events(first.proposal_id, cursor=0, limit=10)
        assert len(ev_page.events) >= 1
        assert ev_page.chain_valid.get("valid") is True

        # Agent run creation + cancel
        run = client_a.create_agent_run(
            CreateAgentRunRequest(environment="staging", objective="Python SDK test run")
        )
        assert run.status == "queued"
        cancelled = client_a.cancel_agent_run(run.id, reason="py test stop")
        assert cancelled.status == "cancelling"

        # Attenuated delegation create -> use -> revoke
        delegated = client_a.create_delegation(
            CreateDelegationRequest(
                delegate_name="py-child",
                scopes=["read"],
                ttl_seconds=300,
                max_calls=5,
            )
        )
        assert delegated.delegation.depth == 1
        assert delegated.token.startswith("hr_del_")
        with HandrailClient(url, delegated.token, trust_env=False) as child:
            assert len(child.list_allowed_actions("staging")) >= 1
            # Child lacks 'propose' scope -> 403 FORBIDDEN
            with pytest.raises(HandrailApiError) as scope_exc:
                child.propose_change(req, idempotency_key=f"py-child-{uuid.uuid4()}")
            assert scope_exc.value.status_code == 403
            assert scope_exc.value.code == "FORBIDDEN"

        rev = client_a.revoke_delegation(delegated.delegation.id)
        assert delegated.delegation.id in rev["revoked_delegation_ids"]


@pytest.mark.asyncio
async def test_async_client_against_live_control_plane(live_control_plane):
    url = live_control_plane["url"]
    token_a = live_control_plane["tenantAToken"]

    async with AsyncHandrailClient(url, token_a, trust_env=False) as client:
        actions = await client.list_allowed_actions("staging")
        assert len(actions) >= 1

        proposed = await client.propose_change(
            CreateProposalRequest(
                action_name="customer.set_support_tier",
                action_version=1,
                environment="staging",
                parameters={"customer_id": "cus_102", "support_tier": "priority"},
                reason="Python async client test",
                mode="shadow",
            ),
            idempotency_key=f"py-async-{uuid.uuid4()}",
        )
        status = await client.get_change_status(proposed.proposal_id)
        assert status.proposal.id == proposed.proposal_id

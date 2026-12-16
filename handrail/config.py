"""Typed configuration parsing. Secret values are resolved from the environment."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator

from handrail.core.models import validate_qualified_table
from handrail.core.policy import TablePolicy


class StrictConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class DatabaseConfig(StrictConfig):
    target_dsn_env: str = "TARGET_DSN"
    store_dsn_env: str = "STORE_DSN"
    migration_dsn_env: str = "STORE_MIGRATION_DSN"
    operator_dsn_env: str = "STORE_ADMIN_DSN"
    application_role: str = "handrail_runtime"
    reader_role: str = "handrail_reader"
    writer_role: str = "handrail_writer"
    encryption_key_env: str = "HANDRAIL_ENCRYPTION_KEY"
    require_tls: bool = True

    @field_validator("application_role", "reader_role", "writer_role")
    @classmethod
    def valid_role(cls, value: str) -> str:
        from handrail.pg.identifiers import validate_identifier

        return validate_identifier(value)


class LimitsConfig(StrictConfig):
    max_rows: int = Field(default=25, ge=1, le=25)
    proposal_ttl_seconds: int = Field(default=86_400, ge=60, le=604_800)
    statement_timeout_ms: int = Field(default=10_000, ge=100, le=60_000)
    lock_timeout_ms: int = Field(default=2_000, ge=100, le=10_000)
    undo_window_seconds: int = Field(default=86_400, ge=60, le=604_800)


class SlackConfig(StrictConfig):
    workspace_id: str
    channel_id: str
    approver_user_ids: tuple[str, ...] = Field(min_length=2)
    app_token_env: str = "SLACK_APP_TOKEN"
    bot_token_env: str = "SLACK_BOT_TOKEN"
    signing_key_env: str = "HANDRAIL_APPROVAL_SIGNING_KEY"

    @field_validator("approver_user_ids")
    @classmethod
    def unique_approvers(cls, ids: tuple[str, ...]) -> tuple[str, ...]:
        if len(ids) != len(set(ids)) or any(not value.strip() for value in ids):
            raise ValueError("approver IDs must be unique and non-blank")
        return ids


class AgentConfig(StrictConfig):
    token_env: str
    principal: str


class MCPConfig(StrictConfig):
    host: str = "127.0.0.1"
    port: int = Field(default=8765, ge=1, le=65_535)
    allowed_hosts: tuple[str, ...] = ("localhost", "127.0.0.1")


class HandrailConfig(StrictConfig):
    database: DatabaseConfig = DatabaseConfig()
    limits: LimitsConfig = LimitsConfig()
    mcp: MCPConfig = MCPConfig()
    slack: SlackConfig
    tables: dict[str, TablePolicy]
    agents: dict[str, AgentConfig] = Field(default_factory=dict)
    writes_enabled: bool = False

    @field_validator("tables")
    @classmethod
    def validate_tables(cls, tables: dict[str, TablePolicy]) -> dict[str, TablePolicy]:
        from handrail.pg.identifiers import validate_identifier

        for name in tables:
            validate_qualified_table(name)
            policy = tables[name]
            for identifier in (*policy.writable, *policy.where_columns, *policy.allowed_triggers):
                validate_identifier(identifier)
            if policy.max_rows is not None and not 1 <= policy.max_rows <= 25:
                raise ValueError(f"{name} max_rows must be between 1 and 25")
        if not tables:
            raise ValueError("at least one table policy must be configured")
        return tables

    def resolve_secret(self, env_name: str) -> str:
        value = os.environ.get(env_name)
        if not value:
            raise ValueError(f"required environment variable {env_name} is not set")
        return value


def load_config(path: str | Path) -> HandrailConfig:
    with Path(path).open("r", encoding="utf-8") as stream:
        raw: Any = yaml.safe_load(stream)
    if not isinstance(raw, dict):
        raise ValueError("configuration must be a YAML object")
    return HandrailConfig.model_validate(raw)

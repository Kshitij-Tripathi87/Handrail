import type { SqliteDatabase } from "./sqlite.js";
import {
  CONTROL_PLANE_TABLES,
  TARGET_FIXTURE_TABLES,
  type DbEngine,
  type PortableType,
  type TableSpec,
} from "./schema-spec.js";

export interface ObservedColumn {
  name: string;
  nullable: boolean;
  typeClass: PortableType;
  isPk: boolean;
}

export interface ParityMismatch {
  table: string;
  detail: string;
}

function classifySqlType(rawType: string, declaredSpecType?: PortableType): PortableType {
  const t = rawType.toLowerCase();
  if (t.includes("uuid") || t.includes("char(36)")) return "uuid_text";
  if (t.includes("json")) return "json_payload";
  if (t.includes("timestamptz") || t.includes("datetime")) return "timestamp_utc";
  if (t.includes("boolean") || t.includes("tinyint(1)")) return "bool";
  if (t.includes("bigint") || t === "integer" || t === "int") {
    if (declaredSpecType === "bool") return "bool";
    return "int64";
  }
  if (declaredSpecType && (declaredSpecType === "uuid_text" || declaredSpecType === "timestamp_utc" || declaredSpecType === "json_payload")) {
    return declaredSpecType;
  }
  return "text";
}

export function checkSqliteParity(db: SqliteDatabase, specs: TableSpec[]): ParityMismatch[] {
  const mismatches: ParityMismatch[] = [];
  const existingTables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((r) => r.name);

  const specNames = new Set(specs.map((s) => s.name));
  for (const existing of existingTables) {
    if (!specNames.has(existing)) {
      mismatches.push({ table: existing, detail: `Unexpected extra table '${existing}' not in schema-spec` });
    }
  }

  for (const spec of specs) {
    if (!existingTables.includes(spec.name)) {
      mismatches.push({ table: spec.name, detail: `Missing table '${spec.name}'` });
      continue;
    }

    const pragmaCols = db.prepare(`PRAGMA table_info(${spec.name})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }>;

    const observedMap = new Map<string, ObservedColumn>();
    for (const c of pragmaCols) {
      const colSpec = spec.columns.find((sc) => sc.name === c.name);
      observedMap.set(c.name, {
        name: c.name,
        nullable: c.notnull === 0 && c.pk === 0,
        typeClass: classifySqlType(c.type, colSpec?.type),
        isPk: c.pk > 0,
      });
    }

    for (const colSpec of spec.columns) {
      const obs = observedMap.get(colSpec.name);
      if (!obs) {
        mismatches.push({ table: spec.name, detail: `Missing column '${colSpec.name}'` });
        continue;
      }
      const expectedNullable = Boolean(colSpec.nullable);
      if (obs.nullable !== expectedNullable) {
        mismatches.push({
          table: spec.name,
          detail: `Column '${colSpec.name}' nullability mismatch: expected ${expectedNullable}, got ${obs.nullable}`,
        });
      }
      if (obs.typeClass !== colSpec.type) {
        mismatches.push({
          table: spec.name,
          detail: `Column '${colSpec.name}' type class mismatch: expected ${colSpec.type}, got ${obs.typeClass}`,
        });
      }
      const expectedPk = spec.primaryKey.includes(colSpec.name);
      if (obs.isPk !== expectedPk) {
        mismatches.push({
          table: spec.name,
          detail: `Column '${colSpec.name}' PK mismatch: expected ${expectedPk}, got ${obs.isPk}`,
        });
      }
    }
  }

  return mismatches;
}

export function getAllSpecs(): { controlPlane: TableSpec[]; target: TableSpec[] } {
  return { controlPlane: CONTROL_PLANE_TABLES, target: TARGET_FIXTURE_TABLES };
}

export type { DbEngine, TableSpec };

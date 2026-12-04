export interface DatabaseRow {
  [key: string]: unknown;
}

export function readString(row: DatabaseRow, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error(`Invalid database value for ${key}`);
  return value;
}

export function readNullableString(row: DatabaseRow, key: string): string | null {
  const value = row[key];
  if (value !== null && typeof value !== "string") {
    throw new Error(`Invalid database value for ${key}`);
  }
  return value;
}

export function readInteger(row: DatabaseRow, key: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Invalid database value for ${key}`);
  }
  return value;
}

export function readNullableInteger(row: DatabaseRow, key: string): number | null {
  const value = row[key];
  if (value !== null && (typeof value !== "number" || !Number.isSafeInteger(value))) {
    throw new Error(`Invalid database value for ${key}`);
  }
  return value;
}

export function readBooleanFlag(row: DatabaseRow, key: string): boolean {
  const value = row[key];
  if (value !== 0 && value !== 1) {
    throw new Error(`Invalid database value for ${key}`);
  }
  return value === 1;
}

export function readStringArrayJson(row: DatabaseRow, key: string): readonly string[] {
  const parsed = JSON.parse(readString(row, key)) as unknown;
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    throw new Error(`Invalid database value for ${key}`);
  }
  return parsed;
}

export function readNullableStringArrayJson(
  row: DatabaseRow,
  key: string,
): readonly string[] | null {
  const raw = readNullableString(row, key);
  if (raw === null) return null;
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    throw new Error(`Invalid database value for ${key}`);
  }
  return parsed;
}

export function escapeSqlLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

#!/usr/bin/env bun
// @bun

// src/cli.ts
import { spawn } from "child_process";

// ../server/dist/index.js
var SUPPORTED_KEYS = new Set([
  "oneOf",
  "type",
  "enum",
  "format",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "uniqueItems",
  "items",
  "properties",
  "required",
  "additionalProperties"
]);
var RUNTIME_TYPES = new Set([
  "array",
  "boolean",
  "integer",
  "number",
  "null",
  "object",
  "string"
]);
var RUNTIME_FORMATS = new Set([
  "date-time",
  "email",
  "uri",
  "uri-reference"
]);
var isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var fail = (path, message) => ({
  ok: false,
  error: "invalid_request",
  path,
  message
});
var schemaTypes = (schema) => schema.type === undefined ? [] : Array.isArray(schema.type) ? [...schema.type] : typeof schema.type === "string" ? [schema.type] : [...schema.type];
var canonical = (value) => Array.isArray(value) ? value.map(canonical) : isRecord(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
var same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function matchesFormat(format, value) {
  if (format === "date-time")
    return !Number.isNaN(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}T/.test(value) && /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
  if (format === "email")
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  try {
    const url = new URL(value, "https://authless.invalid");
    return format === "uri-reference" ? true : Boolean(url.protocol && (value.includes("://") || /^[A-Za-z][\w+.-]*:/.test(value)));
  } catch {
    return false;
  }
}
function matchesType(type, value) {
  if (type === "null")
    return value === null;
  if (type === "array")
    return Array.isArray(value);
  if (type === "object")
    return isRecord(value);
  if (type === "integer")
    return Number.isSafeInteger(value);
  if (type === "number")
    return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}
function validate(schema, value, path, mode) {
  if (schema.oneOf) {
    let matched;
    for (const branch of schema.oneOf) {
      const result = validate(branch, value, path, mode);
      if (!result.ok)
        continue;
      if (matched)
        return fail(path, "must match exactly one schema");
      matched = result;
    }
    if (!matched)
      return fail(path, "must match exactly one schema");
    const { oneOf: _branches, ...constraints } = schema;
    if (Object.keys(constraints).length === 0)
      return matched;
    const common = validate(constraints, value, path, mode);
    if (!common.ok)
      return common;
    return {
      ok: true,
      value: isRecord(common.value) && isRecord(matched.value) ? { ...common.value, ...matched.value } : matched.value
    };
  }
  const allowed = schemaTypes(schema);
  if (allowed.length && !allowed.some((type) => matchesType(type, value)))
    return fail(path, "type mismatch");
  if (schema.enum && !schema.enum.some((item) => same(item, value)))
    return fail(path, "not in enum");
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength)
      return fail(path, "too short");
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      return fail(path, "too long");
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value))
      return fail(path, "pattern mismatch");
    if (schema.format && !matchesFormat(schema.format, value))
      return fail(path, `invalid ${schema.format}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      return fail(path, "below minimum");
    if (schema.maximum !== undefined && value > schema.maximum)
      return fail(path, "above maximum");
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      return fail(path, "too few items");
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      return fail(path, "too many items");
    if (schema.uniqueItems && value.some((item, index) => value.slice(0, index).some((prior) => same(prior, item))))
      return fail(path, "items must be unique");
    if (schema.items) {
      const projected = [];
      for (let index = 0;index < value.length; index++) {
        const result = validate(schema.items, value[index], `${path}/${index}`, mode);
        if (!result.ok)
          return result;
        projected.push(result.value);
      }
      return { ok: true, value: projected };
    }
  }
  if (isRecord(value)) {
    const output = {};
    const properties = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    for (const name of required)
      if (!Object.hasOwn(value, name))
        return fail(`${path}/${name}`, "required property missing");
    for (const [name, item] of Object.entries(value)) {
      const child = properties[name];
      if (child) {
        const result = validate(child, item, `${path}/${name}`, mode);
        if (!result.ok)
          return result;
        output[name] = result.value;
        continue;
      }
      if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        const result = validate(schema.additionalProperties, item, `${path}/${name}`, mode);
        if (!result.ok)
          return result;
        output[name] = result.value;
        continue;
      }
      if (schema.additionalProperties === true) {
        output[name] = item;
        continue;
      }
      if (mode === "reject")
        return fail(`${path}/${name}`, "additional property");
    }
    return { ok: true, value: output };
  }
  return { ok: true, value };
}
function validateRuntimeSchema(schema, value, options = {}) {
  return validate(schema, value, "$", options.mode ?? "reject");
}
function schemaError(path, message) {
  throw new Error(`Invalid runtime schema at ${path}: ${message}`);
}
function assertSchema(schema, path, seen) {
  if (!isRecord(schema))
    schemaError(path, "expected object");
  if (seen.has(schema))
    return;
  seen.add(schema);
  for (const key of Object.keys(schema))
    if (!SUPPORTED_KEYS.has(key))
      throw new Error(`Unsupported runtime schema keyword '${key}' at ${path}`);
  if (schema.oneOf !== undefined) {
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length === 0)
      schemaError(`${path}.oneOf`, "expected non-empty schema array");
    for (const [index, branch] of schema.oneOf.entries())
      assertSchema(branch, `${path}.oneOf[${index}]`, seen);
  }
  const type = schema.type;
  const typeValues = type === undefined ? [] : Array.isArray(type) ? type : [type];
  if (typeValues.length === 0 && type !== undefined || typeValues.some((value) => typeof value !== "string" || !RUNTIME_TYPES.has(value)))
    schemaError(`${path}.type`, "expected supported type or type union");
  if (schema.enum !== undefined && !Array.isArray(schema.enum))
    schemaError(`${path}.enum`, "expected array");
  if (schema.format !== undefined && (typeof schema.format !== "string" || !RUNTIME_FORMATS.has(schema.format)))
    schemaError(`${path}.format`, "expected supported format");
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"]) {
    const value = schema[key];
    if (value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0))
      schemaError(`${path}.${key}`, "expected non-negative integer");
  }
  for (const key of ["minimum", "maximum"]) {
    const value = schema[key];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value)))
      schemaError(`${path}.${key}`, "expected finite number");
  }
  const minLength = schema.minLength;
  const maxLength = schema.maxLength;
  if (typeof minLength === "number" && typeof maxLength === "number" && minLength > maxLength)
    schemaError(path, "minLength exceeds maxLength");
  const minItems = schema.minItems;
  const maxItems = schema.maxItems;
  if (typeof minItems === "number" && typeof maxItems === "number" && minItems > maxItems)
    schemaError(path, "minItems exceeds maxItems");
  const minimum = schema.minimum;
  const maximum = schema.maximum;
  if (typeof minimum === "number" && typeof maximum === "number" && minimum > maximum)
    schemaError(path, "minimum exceeds maximum");
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string")
      schemaError(`${path}.pattern`, "expected string");
    try {
      new RegExp(schema.pattern);
    } catch {
      schemaError(`${path}.pattern`, "invalid regular expression");
    }
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean")
    schemaError(`${path}.uniqueItems`, "expected boolean");
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((value) => typeof value !== "string") || new Set(schema.required).size !== schema.required.length)
      schemaError(`${path}.required`, "expected unique string array");
  }
  if (schema.properties !== undefined && !isRecord(schema.properties))
    schemaError(`${path}.properties`, "expected object");
  if (schema.items !== undefined && !isRecord(schema.items))
    schemaError(`${path}.items`, "expected object");
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean" && !isRecord(schema.additionalProperties))
    schemaError(`${path}.additionalProperties`, "expected boolean or object");
  for (const [name, child] of Object.entries(schema.properties ?? {}))
    assertSchema(child, `${path}.properties.${name}`, seen);
  if (schema.items)
    assertSchema(schema.items, `${path}.items`, seen);
  if (isRecord(schema.additionalProperties))
    assertSchema(schema.additionalProperties, `${path}.additionalProperties`, seen);
}
function assertSupportedRuntimeSchema(schema, path = "$", seen = new Set) {
  assertSchema(schema, path, seen);
}
function readRuntimeSchema(schema) {
  assertSupportedRuntimeSchema(schema);
  return schema;
}
var correlationIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
var errorCodePattern = /^[A-Za-z][A-Za-z0-9._:-]{1,127}$/;
function isValidCorrelationId(value) {
  return typeof value === "string" && correlationIdPattern.test(value);
}
function normalizeCorrelationId(value) {
  return isValidCorrelationId(value) ? value : crypto.randomUUID();
}
function isSafeApiErrorCode(value) {
  return typeof value === "string" && errorCodePattern.test(value);
}
function readApiErrorCode(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return;
  const body = value;
  if (isSafeApiErrorCode(body.error))
    return body.error;
  if (isSafeApiErrorCode(body.code))
    return body.code;
  return;
}
function retryAtFromHeader(value, now) {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const seconds = value === undefined || value === null ? Number.NaN : Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return safeNow + Math.min(seconds, 86400) * 1000;
  }
  const date = value ? Date.parse(value) : Number.NaN;
  if (Number.isFinite(date) && date >= safeNow)
    return Math.min(date, safeNow + 86400000);
  return safeNow + 60000;
}
function hasCode(code, ...values) {
  return values.includes(code);
}
function classifyApiFailure(input) {
  const code = typeof input.code === "string" && input.code.length > 0 ? input.code : "request_failed";
  const status = input.status;
  if (hasCode(code, "unauthorized", "session_required") || status === 401)
    return { action: "sign-in", code, kind: "session", status };
  if (hasCode(code, "resource_not_found", "not_found") || code.endsWith("_not_found") || status === 404)
    return { action: "return", code, kind: "missing", status };
  if (hasCode(code, "permission_denied", "forbidden", "insufficient_permission", "action_not_permitted") || status === 403)
    return { action: "switch-context", code, kind: "permission", status };
  if (status === 429) {
    const now = input.now ?? Date.now();
    return {
      action: "retry",
      code,
      kind: "rate-limit",
      retryAt: retryAtFromHeader(input.retryAfter, now),
      status
    };
  }
  if (status === 409 || status === 412 || status === 428)
    return {
      action: "retry",
      code,
      kind: "conflict",
      preserveEdits: true,
      status
    };
  if (hasCode(code, "provider_failure", "provider_error", "provider_unavailable"))
    return {
      action: "contact-support",
      code,
      kind: "provider",
      outcome: "unknown",
      status
    };
  if (hasCode(code, "billing_preflight_unavailable"))
    return {
      action: "retry",
      code,
      kind: "unavailable",
      outcome: "not-applied",
      status
    };
  if (status === 408 || status === 0)
    return {
      action: "inspect-status",
      code,
      kind: "network",
      outcome: "unknown",
      status
    };
  if (status === 400 || status === 422)
    return { action: "return", code, kind: "validation", status };
  if (status >= 500 && status <= 599)
    return {
      action: "inspect-status",
      code,
      kind: "unavailable",
      outcome: "unknown",
      status
    };
  return {
    action: "contact-support",
    code,
    kind: "provider",
    outcome: "unknown",
    status
  };
}
var policyValidationFields = [
  "appIdentity",
  "consentPurpose",
  "correlation",
  "eligibleMethods",
  "emailAuthentication",
  "enrollmentMode",
  "recovery",
  "requestedClaims",
  "requiredAssurance",
  "session"
];
function parsePolicyValidationField(value) {
  return policyValidationFields.find((field) => field === value);
}
var phaseOneAuthenticationMethods = [
  "M-01",
  "M-02",
  "M-04",
  "M-06",
  "M-08",
  "M-10",
  "M-12"
];
var methods = new Set(phaseOneAuthenticationMethods);
var claims = new Set([
  "email",
  "email_verified",
  "name",
  "picture",
  "preferred_username",
  "workspace_subject"
]);
var enrollmentModes = new Set([
  "administrator_approval",
  "invitation_only",
  "open"
]);
var ConnectionEnvironmentSchema = readRuntimeSchema(JSON.parse('{"type":"string","enum":["test","production"]}'));
var ConnectionRevokeScopeSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["all"]}}},{"type":"object","additionalProperties":false,"required":["kind","environment"],"properties":{"kind":{"type":"string","enum":["environment"]},"environment":{"type":"string","enum":["test","production"]}}}]}'));
var PersonalConnectionAccessSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}'));
var PersonalConnectionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["app","consent","environment","id","lastUsedAt","membership","permittedAccess","revokedAt","updatedAt","workspace"],"properties":{"app":{"type":"object","additionalProperties":false,"required":["description","name","supportEmail"],"properties":{"description":{"type":"string"},"name":{"type":"string"},"supportEmail":{"type":"string"}}},"consent":{"type":["object","null"],"additionalProperties":false,"required":["grantedAt","grantedClaims","noticeVersion","purpose","state","subjectBoundary"],"properties":{"grantedAt":{"type":"string","format":"date-time"},"grantedClaims":{"type":"array","items":{"type":"string","enum":["email","email_verified","name","picture","preferred_username","workspace_subject"]}},"noticeVersion":{"type":"integer","minimum":1},"purpose":{"type":"string"},"state":{"type":"string","enum":["active","revoked"]},"subjectBoundary":{"type":"string","enum":["app","workspace"]}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind"],"properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["test","production"]}}},"id":{"type":"string"},"lastUsedAt":{"type":["string","null"],"format":"date-time"},"membership":{"type":"object","additionalProperties":false,"required":["status","version"],"properties":{"status":{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]},"version":{"type":"integer","minimum":1}}},"permittedAccess":{"type":"object","additionalProperties":false,"required":["entitlements","roles"],"properties":{"entitlements":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}},"roles":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}}}},"revokedAt":{"type":["string","null"],"format":"date-time"},"updatedAt":{"type":"string","format":"date-time"},"workspace":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string"}}}}}'));
var PersonalConnectionEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["connection"],"properties":{"connection":{"type":"object","additionalProperties":false,"required":["app","consent","environment","id","lastUsedAt","membership","permittedAccess","revokedAt","updatedAt","workspace"],"properties":{"app":{"type":"object","additionalProperties":false,"required":["description","name","supportEmail"],"properties":{"description":{"type":"string"},"name":{"type":"string"},"supportEmail":{"type":"string"}}},"consent":{"type":["object","null"],"additionalProperties":false,"required":["grantedAt","grantedClaims","noticeVersion","purpose","state","subjectBoundary"],"properties":{"grantedAt":{"type":"string","format":"date-time"},"grantedClaims":{"type":"array","items":{"type":"string","enum":["email","email_verified","name","picture","preferred_username","workspace_subject"]}},"noticeVersion":{"type":"integer","minimum":1},"purpose":{"type":"string"},"state":{"type":"string","enum":["active","revoked"]},"subjectBoundary":{"type":"string","enum":["app","workspace"]}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind"],"properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["test","production"]}}},"id":{"type":"string"},"lastUsedAt":{"type":["string","null"],"format":"date-time"},"membership":{"type":"object","additionalProperties":false,"required":["status","version"],"properties":{"status":{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]},"version":{"type":"integer","minimum":1}}},"permittedAccess":{"type":"object","additionalProperties":false,"required":["entitlements","roles"],"properties":{"entitlements":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}},"roles":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}}}},"revokedAt":{"type":["string","null"],"format":"date-time"},"updatedAt":{"type":"string","format":"date-time"},"workspace":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string"}}}}}}}'));
var RevokePersonalConnectionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["confirmed"],"properties":{"confirmed":{"type":"boolean"},"expectedVersion":{"type":"integer","minimum":1},"scope":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["all"]}}},{"type":"object","additionalProperties":false,"required":["kind","environment"],"properties":{"kind":{"type":"string","enum":["environment"]},"environment":{"type":"string","enum":["test","production"]}}}]}}}'));
var RevokePersonalConnectionEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["connection","replayed"],"properties":{"connection":{"type":"object","additionalProperties":false,"required":["app","consent","environment","id","lastUsedAt","membership","permittedAccess","revokedAt","updatedAt","workspace"],"properties":{"app":{"type":"object","additionalProperties":false,"required":["description","name","supportEmail"],"properties":{"description":{"type":"string"},"name":{"type":"string"},"supportEmail":{"type":"string"}}},"consent":{"type":["object","null"],"additionalProperties":false,"required":["grantedAt","grantedClaims","noticeVersion","purpose","state","subjectBoundary"],"properties":{"grantedAt":{"type":"string","format":"date-time"},"grantedClaims":{"type":"array","items":{"type":"string","enum":["email","email_verified","name","picture","preferred_username","workspace_subject"]}},"noticeVersion":{"type":"integer","minimum":1},"purpose":{"type":"string"},"state":{"type":"string","enum":["active","revoked"]},"subjectBoundary":{"type":"string","enum":["app","workspace"]}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind"],"properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["test","production"]}}},"id":{"type":"string"},"lastUsedAt":{"type":["string","null"],"format":"date-time"},"membership":{"type":"object","additionalProperties":false,"required":["status","version"],"properties":{"status":{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]},"version":{"type":"integer","minimum":1}}},"permittedAccess":{"type":"object","additionalProperties":false,"required":["entitlements","roles"],"properties":{"entitlements":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}},"roles":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}}}},"revokedAt":{"type":["string","null"],"format":"date-time"},"updatedAt":{"type":"string","format":"date-time"},"workspace":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string"}}}}},"replayed":{"type":"boolean"}}}'));
var PersonalConnectionErrorEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["error"],"properties":{"error":{"type":"string"},"connection":{"type":"object","additionalProperties":false,"required":["app","consent","environment","id","lastUsedAt","membership","permittedAccess","revokedAt","updatedAt","workspace"],"properties":{"app":{"type":"object","additionalProperties":false,"required":["description","name","supportEmail"],"properties":{"description":{"type":"string"},"name":{"type":"string"},"supportEmail":{"type":"string"}}},"consent":{"type":["object","null"],"additionalProperties":false,"required":["grantedAt","grantedClaims","noticeVersion","purpose","state","subjectBoundary"],"properties":{"grantedAt":{"type":"string","format":"date-time"},"grantedClaims":{"type":"array","items":{"type":"string","enum":["email","email_verified","name","picture","preferred_username","workspace_subject"]}},"noticeVersion":{"type":"integer","minimum":1},"purpose":{"type":"string"},"state":{"type":"string","enum":["active","revoked"]},"subjectBoundary":{"type":"string","enum":["app","workspace"]}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind"],"properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["test","production"]}}},"id":{"type":"string"},"lastUsedAt":{"type":["string","null"],"format":"date-time"},"membership":{"type":"object","additionalProperties":false,"required":["status","version"],"properties":{"status":{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]},"version":{"type":"integer","minimum":1}}},"permittedAccess":{"type":"object","additionalProperties":false,"required":["entitlements","roles"],"properties":{"entitlements":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}},"roles":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["description","effectiveAt","expiresAt","key","revokedAt","state"],"properties":{"description":{"type":"string"},"effectiveAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"key":{"type":"string"},"revokedAt":{"type":["string","null"],"format":"date-time"},"state":{"type":"string","enum":["active","expired","revoked","scheduled"]}}}}}},"revokedAt":{"type":["string","null"],"format":"date-time"},"updatedAt":{"type":"string","format":"date-time"},"workspace":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string"}}}}}}}'));
var WorkspaceCreditSourceSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}'));
var WorkspaceCreditLotSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["lotId","meterKey","unit","grantedUnits","allocatedUnits","adjustedUnits","remainingUnits","startsAt","expiresAt","source"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"grantedUnits":{"type":"string","pattern":"^[0-9]+$"},"allocatedUnits":{"type":"string","pattern":"^[0-9]+$"},"adjustedUnits":{"type":"string","pattern":"^[0-9]+$"},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}}'));
var WorkspaceCreditAllocationSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["lotId","units"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"string","pattern":"^[0-9]+$"}}}'));
var WorkspaceCreditHistoryEventSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","consumptionId","meterKey","unit","units","occurredAt","allocations","remainingUnits"],"properties":{"kind":{"type":"string","enum":["consumption"]},"consumptionId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"allocations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","units"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"string","pattern":"^[0-9]+$"}}}},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"}}},{"type":"object","additionalProperties":false,"required":["kind","lotId","meterKey","unit","units","occurredAt","startsAt","expiresAt","source"],"properties":{"kind":{"type":"string","enum":["grant"]},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}},{"type":"object","additionalProperties":false,"required":["kind","adjustmentId","lotId","meterKey","unit","units","occurredAt","reason"],"properties":{"kind":{"type":"string","enum":["adjustment"]},"adjustmentId":{"type":"string","minLength":1,"maxLength":256},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"reason":{"type":"string","enum":["expiry","refund","chargeback","cancellation","correction"]}}}]}'));
var WorkspaceCreditPoolSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["meterKey","unit","balanceUnits"],"properties":{"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"balanceUnits":{"type":"string","pattern":"^[0-9]+$"}}}'));
var WorkspaceCreditPoolListSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["pools","nextCursor"],"properties":{"pools":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["meterKey","unit","balanceUnits"],"properties":{"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"balanceUnits":{"type":"string","pattern":"^[0-9]+$"}}}},"nextCursor":{"type":["string","null"],"maxLength":4096}}}'));
var WorkspaceCreditSnapshotSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["balanceUnits","lots","history","nextCursor"],"properties":{"balanceUnits":{"type":"string","pattern":"^[0-9]+$"},"lots":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","meterKey","unit","grantedUnits","allocatedUnits","adjustedUnits","remainingUnits","startsAt","expiresAt","source"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"grantedUnits":{"type":"string","pattern":"^[0-9]+$"},"allocatedUnits":{"type":"string","pattern":"^[0-9]+$"},"adjustedUnits":{"type":"string","pattern":"^[0-9]+$"},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}}},"history":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","consumptionId","meterKey","unit","units","occurredAt","allocations","remainingUnits"],"properties":{"kind":{"type":"string","enum":["consumption"]},"consumptionId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"allocations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","units"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"string","pattern":"^[0-9]+$"}}}},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"}}},{"type":"object","additionalProperties":false,"required":["kind","lotId","meterKey","unit","units","occurredAt","startsAt","expiresAt","source"],"properties":{"kind":{"type":"string","enum":["grant"]},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}},{"type":"object","additionalProperties":false,"required":["kind","adjustmentId","lotId","meterKey","unit","units","occurredAt","reason"],"properties":{"kind":{"type":"string","enum":["adjustment"]},"adjustmentId":{"type":"string","minLength":1,"maxLength":256},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"reason":{"type":"string","enum":["expiry","refund","chargeback","cancellation","correction"]}}}]}},"nextCursor":{"type":["string","null"],"maxLength":4096}}}'));
var WorkspaceCreditPoolListResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["ok","kind","pools","nextCursor"],"properties":{"ok":{"type":"boolean","enum":[true]},"kind":{"type":"string","enum":["credit_pools"]},"pools":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["meterKey","unit","balanceUnits"],"properties":{"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"balanceUnits":{"type":"string","pattern":"^[0-9]+$"}}}},"nextCursor":{"type":["string","null"],"maxLength":4096}}}'));
function decodeWorkspaceCreditPoolListResponse(value) {
  const result = validateRuntimeSchema(WorkspaceCreditPoolListResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var WorkspaceCreditSnapshotResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["ok","kind","balanceUnits","lots","history","nextCursor"],"properties":{"ok":{"type":"boolean","enum":[true]},"kind":{"type":"string","enum":["credit_balance"]},"balanceUnits":{"type":"string","pattern":"^[0-9]+$"},"lots":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","meterKey","unit","grantedUnits","allocatedUnits","adjustedUnits","remainingUnits","startsAt","expiresAt","source"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"grantedUnits":{"type":"string","pattern":"^[0-9]+$"},"allocatedUnits":{"type":"string","pattern":"^[0-9]+$"},"adjustedUnits":{"type":"string","pattern":"^[0-9]+$"},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}}},"history":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","consumptionId","meterKey","unit","units","occurredAt","allocations","remainingUnits"],"properties":{"kind":{"type":"string","enum":["consumption"]},"consumptionId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"allocations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","units"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"string","pattern":"^[0-9]+$"}}}},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"}}},{"type":"object","additionalProperties":false,"required":["kind","lotId","meterKey","unit","units","occurredAt","startsAt","expiresAt","source"],"properties":{"kind":{"type":"string","enum":["grant"]},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}},{"type":"object","additionalProperties":false,"required":["kind","adjustmentId","lotId","meterKey","unit","units","occurredAt","reason"],"properties":{"kind":{"type":"string","enum":["adjustment"]},"adjustmentId":{"type":"string","minLength":1,"maxLength":256},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"reason":{"type":"string","enum":["expiry","refund","chargeback","cancellation","correction"]}}}]}},"nextCursor":{"type":["string","null"],"maxLength":4096}}}'));
function decodeWorkspaceCreditSnapshotResponse(value) {
  const result = validateRuntimeSchema(WorkspaceCreditSnapshotResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var WorkspaceCreditConsumptionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["customerId","meterKey","unit","actionKey","units"],"properties":{"customerId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"actionKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var WorkspaceCreditConsumptionResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["ok","kind","outcome","consumptionId","allocations","remainingUnits","occurredAt"],"properties":{"ok":{"type":"boolean","enum":[true]},"kind":{"type":"string","enum":["credit_consumption"]},"outcome":{"type":"string","enum":["accepted","replayed"]},"consumptionId":{"type":"string","minLength":1,"maxLength":256},"allocations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","units"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"string","pattern":"^[0-9]+$"}}}},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"}}}'));
function decodeWorkspaceCreditConsumptionResponse(value) {
  const result = validateRuntimeSchema(WorkspaceCreditConsumptionResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var PersonalCommerceCreditPoolListEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["pools","nextCursor"],"properties":{"pools":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["meterKey","unit","balanceUnits"],"properties":{"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"balanceUnits":{"type":"string","pattern":"^[0-9]+$"}}}},"nextCursor":{"type":["string","null"],"maxLength":4096}}}}}'));
var PersonalCommerceCreditSnapshotEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["balanceUnits","lots","history","nextCursor"],"properties":{"balanceUnits":{"type":"string","pattern":"^[0-9]+$"},"lots":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","meterKey","unit","grantedUnits","allocatedUnits","adjustedUnits","remainingUnits","startsAt","expiresAt","source"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"grantedUnits":{"type":"string","pattern":"^[0-9]+$"},"allocatedUnits":{"type":"string","pattern":"^[0-9]+$"},"adjustedUnits":{"type":"string","pattern":"^[0-9]+$"},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}}},"history":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","consumptionId","meterKey","unit","units","occurredAt","allocations","remainingUnits"],"properties":{"kind":{"type":"string","enum":["consumption"]},"consumptionId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"allocations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","units"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"string","pattern":"^[0-9]+$"}}}},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"}}},{"type":"object","additionalProperties":false,"required":["kind","lotId","meterKey","unit","units","occurredAt","startsAt","expiresAt","source"],"properties":{"kind":{"type":"string","enum":["grant"]},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}},{"type":"object","additionalProperties":false,"required":["kind","adjustmentId","lotId","meterKey","unit","units","occurredAt","reason"],"properties":{"kind":{"type":"string","enum":["adjustment"]},"adjustmentId":{"type":"string","minLength":1,"maxLength":256},"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"units":{"type":"string","pattern":"^[0-9]+$"},"occurredAt":{"type":"string","format":"date-time"},"reason":{"type":"string","enum":["expiry","refund","chargeback","cancellation","correction"]}}}]}},"nextCursor":{"type":["string","null"],"maxLength":4096}}}}}'));
var AppCommerceReversalSourceSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","invoiceId"],"properties":{"kind":{"type":"string","enum":["paid_invoice"]},"invoiceId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId","invoiceRef","paymentRef"],"properties":{"kind":{"type":"string","enum":["addon_renewal"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","purchaseId"],"properties":{"kind":{"type":"string","enum":["one_time_plan"]},"purchaseId":{"type":"string","minLength":1,"maxLength":256}}}]}'));
var AppCommerceReversalDecisionSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt"],"properties":{"kind":{"type":"string","enum":["pending_provider"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt","verifiedAt","lotIds","entitlementIds"],"properties":{"kind":{"type":"string","enum":["verified"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"verifiedAt":{"type":"string","format":"date-time"},"lotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"entitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt","reasonCode"],"properties":{"kind":{"type":"string","enum":["reconciliation"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"reasonCode":{"type":"string","minLength":1,"maxLength":256},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","invoiceId"],"properties":{"kind":{"type":"string","enum":["paid_invoice"]},"invoiceId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId","invoiceRef","paymentRef"],"properties":{"kind":{"type":"string","enum":["addon_renewal"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","purchaseId"],"properties":{"kind":{"type":"string","enum":["one_time_plan"]},"purchaseId":{"type":"string","minLength":1,"maxLength":256}}}]}}}]}'));
var AppCommerceReconciliationListEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt"],"properties":{"kind":{"type":"string","enum":["pending_provider"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt","verifiedAt","lotIds","entitlementIds"],"properties":{"kind":{"type":"string","enum":["verified"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"verifiedAt":{"type":"string","format":"date-time"},"lotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"entitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt","reasonCode"],"properties":{"kind":{"type":"string","enum":["reconciliation"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"reasonCode":{"type":"string","minLength":1,"maxLength":256},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","invoiceId"],"properties":{"kind":{"type":"string","enum":["paid_invoice"]},"invoiceId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId","invoiceRef","paymentRef"],"properties":{"kind":{"type":"string","enum":["addon_renewal"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","purchaseId"],"properties":{"kind":{"type":"string","enum":["one_time_plan"]},"purchaseId":{"type":"string","minLength":1,"maxLength":256}}}]}}}]}}}}'));
var AppCommerceReversalCandidatesEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["decision","creditLots","entitlements"],"properties":{"decision":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt"],"properties":{"kind":{"type":"string","enum":["pending_provider"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt","verifiedAt","lotIds","entitlementIds"],"properties":{"kind":{"type":"string","enum":["verified"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"verifiedAt":{"type":"string","format":"date-time"},"lotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"entitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},{"type":"object","additionalProperties":false,"required":["kind","reason","decisionKey","amount","currency","createdAt","reasonCode"],"properties":{"kind":{"type":"string","enum":["reconciliation"]},"reason":{"type":"string","enum":["refund","chargeback","cancellation"]},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":["string","null"],"pattern":"^[0-9]+$"},"currency":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"reasonCode":{"type":"string","minLength":1,"maxLength":256},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","invoiceId"],"properties":{"kind":{"type":"string","enum":["paid_invoice"]},"invoiceId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","orderId","invoiceRef","paymentRef"],"properties":{"kind":{"type":"string","enum":["addon_renewal"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","purchaseId"],"properties":{"kind":{"type":"string","enum":["one_time_plan"]},"purchaseId":{"type":"string","minLength":1,"maxLength":256}}}]}}}]},"creditLots":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["lotId","meterKey","unit","grantedUnits","allocatedUnits","adjustedUnits","remainingUnits","startsAt","expiresAt","source"],"properties":{"lotId":{"type":"string","minLength":1,"maxLength":256},"meterKey":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"unit":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,127}$","minLength":1,"maxLength":128},"grantedUnits":{"type":"string","pattern":"^[0-9]+$"},"allocatedUnits":{"type":"string","pattern":"^[0-9]+$"},"adjustedUnits":{"type":"string","pattern":"^[0-9]+$"},"remainingUnits":{"type":"string","pattern":"^[0-9]+$"},"startsAt":{"type":"string","format":"date-time"},"expiresAt":{"type":["string","null"],"format":"date-time"},"source":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","orderId","addonRevisionId","customerId"],"properties":{"kind":{"type":"string","enum":["addon_order"]},"orderId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"benefitIndex":{"type":"integer","minimum":0},"renewalProvenance":{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["kind","subscriptionId","invoiceId","planRevisionId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["paid_period"]},"subscriptionId":{"type":"string","minLength":1,"maxLength":256},"invoiceId":{"type":"string","minLength":1,"maxLength":256},"planRevisionId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}},{"type":"object","additionalProperties":false,"required":["kind","grantId","customerId","periodStart","periodEnd"],"properties":{"kind":{"type":"string","enum":["complimentary_period"]},"grantId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}]}}}},"entitlements":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","customerId","featureKey","value","source","startsAt","endsAt"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"featureKey":{"type":"string","minLength":1,"maxLength":256},"value":{"type":["boolean","number","string"]},"source":{"type":"string","enum":["subscription","complimentary","addon"]},"startsAt":{"type":"string","format":"date-time"},"endsAt":{"type":["string","null"],"format":"date-time"}}}}}}}}'));
var AppCommerceRefundResultEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["refundId","status"],"properties":{"refundId":{"type":"string","minLength":1,"maxLength":256},"status":{"type":"string","enum":["pending","succeeded"]}}}}}'));
var AppCommerceReversalResolutionEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["id","decisionKey","allocations","resolvedAt"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"decisionKey":{"type":"string","minLength":1,"maxLength":256},"allocations":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","lotId","units"],"properties":{"kind":{"type":"string","enum":["credit_lot"]},"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}},{"type":"object","additionalProperties":false,"required":["kind","entitlementId"],"properties":{"kind":{"type":"string","enum":["feature_entitlement"]},"entitlementId":{"type":"string","minLength":1,"maxLength":256}}}]}},"resolvedAt":{"type":"string","format":"date-time"}}}}}'));
var AppCommerceSubscriptionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["currentPeriodEnd","currentPeriodStart","id","status"],"properties":{"id":{"type":"string"},"appId":{"type":"string"},"environment":{"type":"string","enum":["test","production"]},"status":{"type":"string","enum":["incomplete","trialing","active","past_due","paused","canceled"]},"currentPeriodStart":{"type":"string","format":"date-time"},"currentPeriodEnd":{"type":"string","format":"date-time"},"cancelAtPeriodEnd":{"type":"boolean"},"resumeAvailable":{"type":"boolean"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"appName":{"type":"string"},"planKey":{"type":["string","null"]},"planName":{"type":["string","null"]},"quantity":{"type":"integer","minimum":1,"maximum":100},"items":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["planRevisionId","quantity","addonIds"],"properties":{"planRevisionId":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"addonIds":{"type":"array","items":{"type":"string"}}}}},"plan":{"type":["object","null"],"additionalProperties":false,"required":["name","price","interval"],"properties":{"name":{"type":"string"},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":"string","enum":["month","year","one_time"]}}},"totalMinor":{"type":["string","null"]},"nextRenewalAt":{"type":["string","null"],"format":"date-time"},"billingStatus":{"type":"string","enum":["incomplete","trialing","active","past_due","paused","unpaid","canceled"]}}}'));
var AppCommerceSubscriptionListEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data","nextCursor"],"properties":{"data":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["currentPeriodEnd","currentPeriodStart","id","status"],"properties":{"id":{"type":"string"},"appId":{"type":"string"},"environment":{"type":"string","enum":["test","production"]},"status":{"type":"string","enum":["incomplete","trialing","active","past_due","paused","canceled"]},"currentPeriodStart":{"type":"string","format":"date-time"},"currentPeriodEnd":{"type":"string","format":"date-time"},"cancelAtPeriodEnd":{"type":"boolean"},"resumeAvailable":{"type":"boolean"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"appName":{"type":"string"},"planKey":{"type":["string","null"]},"planName":{"type":["string","null"]},"quantity":{"type":"integer","minimum":1,"maximum":100},"items":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["planRevisionId","quantity","addonIds"],"properties":{"planRevisionId":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"addonIds":{"type":"array","items":{"type":"string"}}}}},"plan":{"type":["object","null"],"additionalProperties":false,"required":["name","price","interval"],"properties":{"name":{"type":"string"},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":"string","enum":["month","year","one_time"]}}},"totalMinor":{"type":["string","null"]},"nextRenewalAt":{"type":["string","null"],"format":"date-time"},"billingStatus":{"type":"string","enum":["incomplete","trialing","active","past_due","paused","unpaid","canceled"]}}}},"nextCursor":{"type":["string","null"]},"purchases":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","kind","scope","customerId","customerWorkspaceId","planRevisionId","planName","quantity","occurrence","total","status","accessStatus","createdAt","paidAt"],"properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["one_time_plan"]},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerId":{"type":"string"},"customerWorkspaceId":{"type":["string","null"]},"planRevisionId":{"type":"string"},"planName":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"occurrence":{"type":"integer","enum":[0]},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"status":{"type":"string"},"accessStatus":{"type":"string","enum":["active","pending","revoked","unavailable"]},"createdAt":{"type":"string","format":"date-time"},"paidAt":{"type":["string","null"],"format":"date-time"}}}}}}'));
var AppCommercePlanPurchaseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","kind","scope","customerId","customerWorkspaceId","planRevisionId","planName","quantity","occurrence","total","status","accessStatus","createdAt","paidAt"],"properties":{"id":{"type":"string"},"kind":{"type":"string","enum":["one_time_plan"]},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerId":{"type":"string"},"customerWorkspaceId":{"type":["string","null"]},"planRevisionId":{"type":"string"},"planName":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"occurrence":{"type":"integer","enum":[0]},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"status":{"type":"string"},"accessStatus":{"type":"string","enum":["active","pending","revoked","unavailable"]},"createdAt":{"type":"string","format":"date-time"},"paidAt":{"type":["string","null"],"format":"date-time"}}}'));
var AppCommerceInvoiceSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["createdAt","id","status","total"],"properties":{"id":{"type":"string"},"status":{"type":"string","enum":["draft","open","paid","void","uncollectible"]},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"createdAt":{"type":"string","format":"date-time"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"providerInvoiceId":{"type":"string"}}}'));
var AppCommerceInvoiceListEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data","nextCursor"],"properties":{"data":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["createdAt","id","status","total"],"properties":{"id":{"type":"string"},"status":{"type":"string","enum":["draft","open","paid","void","uncollectible"]},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"createdAt":{"type":"string","format":"date-time"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"providerInvoiceId":{"type":"string"}}}},"nextCursor":{"type":["string","null"]}}}'));
var AppCommerceQuoteSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["acceptedAt","addonIds","createdAt","currency","customerId","discount","discountCode","discountDuration","discountDurationCycles","expiresAt","id","idempotencyKey","lineItems","planRevisionId","quantity","scope","status","subtotal","tax","taxPolicy","termsDigest","termsText","termsVersion","total"],"properties":{"id":{"type":"string"},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string"},"appId":{"type":"string"},"environmentId":{"type":"string"}}},"customerId":{"type":"string"},"planRevisionId":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"addonIds":{"type":"array","items":{"type":"string"}},"discountCode":{"type":["string","null"]},"currency":{"type":"string"},"subtotal":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"discount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"tax":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"taxPolicy":{"type":"string","enum":["mock_zero"]},"termsVersion":{"type":"string"},"termsText":{"type":"string"},"termsDigest":{"type":"string"},"discountDuration":{"type":["string","null"],"enum":["once","repeating","forever",null]},"discountDurationCycles":{"type":["integer","null"],"minimum":1},"status":{"type":"string","enum":["open","accepted","expired","consumed"]},"idempotencyKey":{"type":"string"},"lineItems":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["amount","interval","kind","priceId","quantity","unitAmount","occurrence"],"properties":{"kind":{"type":"string","enum":["base","recurring_addon","one_time_addon"]},"priceId":{"type":"string"},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"quantity":{"type":"integer","minimum":1},"unitAmount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"amount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}},"createdAt":{"type":"string","format":"date-time"},"expiresAt":{"type":"string","format":"date-time"},"acceptedAt":{"type":["string","null"],"format":"date-time"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}},"addonTerms":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["addonId","addonRevisionId","revision","price","interval","benefits","expiry","eligibility","standalone","occurrence"],"properties":{"addonId":{"type":"string"},"addonRevisionId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}}}}'));
var AppCommerceQuoteEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["acceptedAt","addonIds","createdAt","currency","customerId","discount","discountCode","discountDuration","discountDurationCycles","expiresAt","id","idempotencyKey","lineItems","planRevisionId","quantity","scope","status","subtotal","tax","taxPolicy","termsDigest","termsText","termsVersion","total"],"properties":{"id":{"type":"string"},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string"},"appId":{"type":"string"},"environmentId":{"type":"string"}}},"customerId":{"type":"string"},"planRevisionId":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"addonIds":{"type":"array","items":{"type":"string"}},"discountCode":{"type":["string","null"]},"currency":{"type":"string"},"subtotal":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"discount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"tax":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"taxPolicy":{"type":"string","enum":["mock_zero"]},"termsVersion":{"type":"string"},"termsText":{"type":"string"},"termsDigest":{"type":"string"},"discountDuration":{"type":["string","null"],"enum":["once","repeating","forever",null]},"discountDurationCycles":{"type":["integer","null"],"minimum":1},"status":{"type":"string","enum":["open","accepted","expired","consumed"]},"idempotencyKey":{"type":"string"},"lineItems":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["amount","interval","kind","priceId","quantity","unitAmount","occurrence"],"properties":{"kind":{"type":"string","enum":["base","recurring_addon","one_time_addon"]},"priceId":{"type":"string"},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"quantity":{"type":"integer","minimum":1},"unitAmount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"amount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}},"createdAt":{"type":"string","format":"date-time"},"expiresAt":{"type":"string","format":"date-time"},"acceptedAt":{"type":["string","null"],"format":"date-time"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}},"addonTerms":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["addonId","addonRevisionId","revision","price","interval","benefits","expiry","eligibility","standalone","occurrence"],"properties":{"addonId":{"type":"string"},"addonRevisionId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}}}}}}'));
var AppCommerceScopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}}'));
var AppCommerceWorkspaceTargetSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}}'));
var AppCommerceContextSelectionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}'));
function decodeAppCommerceContextSelection(value) {
  const result = validateRuntimeSchema(AppCommerceContextSelectionSchema, value, { mode: "reject" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCommerceResolvedContextSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["target","payer","environment"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"environment":{"type":"string","enum":["test","production"]}}}'));
var AppCommerceDisplayAppSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}}'));
var AppCommerceDisplayEnvironmentSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}}'));
var AppCommerceRetainedBillingSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}}'));
var AppCommercePayerChoiceSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":["string","null"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}}]}'));
var AppCommerceWorkspaceContextChoiceSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["kind","target","displayName","app","environment","membership","lifecycle","purchaseAuthority","retainedBilling","payers"],"properties":{"kind":{"type":"string","enum":["workspace"]},"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"displayName":{"type":"string","minLength":1,"maxLength":256},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"purchaseAuthority":{"type":"boolean"},"retainedBilling":{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}},"payers":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":["string","null"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}}]}}}}'));
var AppCommerceRetainedPayerChoiceSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["kind","scope","app","environment","customerId","customerKind","retainedBilling"],"properties":{"kind":{"type":"string","enum":["retained_payer"]},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"retainedBilling":{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}}}}'));
var AppCommerceContextChoicesResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["items","nextCursor","purpose"],"properties":{"items":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","target","displayName","app","environment","membership","lifecycle","purchaseAuthority","retainedBilling","payers"],"properties":{"kind":{"type":"string","enum":["workspace"]},"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"displayName":{"type":"string","minLength":1,"maxLength":256},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"purchaseAuthority":{"type":"boolean"},"retainedBilling":{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}},"payers":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":["string","null"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}}]}}}},{"type":"object","additionalProperties":false,"required":["kind","scope","app","environment","customerId","customerKind","retainedBilling"],"properties":{"kind":{"type":"string","enum":["retained_payer"]},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"retainedBilling":{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}}}}]}},"nextCursor":{"type":["string","null"]},"purpose":{"type":"string","enum":["purchase","billing"]}}}'));
var AppCommerceContextChoicesEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["items","nextCursor","purpose"],"properties":{"items":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","target","displayName","app","environment","membership","lifecycle","purchaseAuthority","retainedBilling","payers"],"properties":{"kind":{"type":"string","enum":["workspace"]},"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"displayName":{"type":"string","minLength":1,"maxLength":256},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"purchaseAuthority":{"type":"boolean"},"retainedBilling":{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}},"payers":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":["string","null"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind","purchaseSelectable","billingSelectable"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"purchaseSelectable":{"type":"boolean"},"billingSelectable":{"type":"boolean"}}}]}}}},{"type":"object","additionalProperties":false,"required":["kind","scope","app","environment","customerId","customerKind","retainedBilling"],"properties":{"kind":{"type":"string","enum":["retained_payer"]},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"name":{"type":"string","minLength":1,"maxLength":256}}},"environment":{"type":"object","additionalProperties":false,"required":["id","kind","name"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"kind":{"type":"string","enum":["test","production"]},"name":{"type":"string","minLength":1,"maxLength":256}}},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]},"retainedBilling":{"type":"object","additionalProperties":false,"required":["invoiceReadAvailable","cancellationAvailable"],"properties":{"invoiceReadAvailable":{"type":"boolean"},"cancellationAvailable":{"type":"boolean"}}}}}]}},"nextCursor":{"type":["string","null"]},"purpose":{"type":"string","enum":["purchase","billing"]}}}}}'));
var CreatePersonalCommerceQuoteRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["appId","planKey"],"properties":{"appId":{"type":"string"},"environment":{"type":"string","enum":["test","production"]},"planKey":{"type":"string"},"quantity":{"type":"integer","minimum":1,"maximum":100},"addOns":{"type":"array","items":{"type":"string"}},"discountCode":{"type":"string"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var AcceptPersonalCommerceQuoteRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["termsDigest"],"properties":{"termsDigest":{"type":"string","minLength":1},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var CreatePersonalCommerceCheckoutRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["acceptedTermsDigest","appId","planKey","returnUrl"],"properties":{"appId":{"type":"string"},"environment":{"type":"string","enum":["test","production"]},"planKey":{"type":"string"},"returnUrl":{"type":"string","format":"uri"},"quantity":{"type":"integer","minimum":1,"maximum":100},"acceptedTermsDigest":{"type":"string","minLength":1},"addOns":{"type":"array","items":{"type":"string"}},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var PersonalCommerceAddonOrderSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["pending"]},"providerCheckoutRef":{"type":"null"},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["open"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["provider_confirmed"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["fulfilled"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"object","additionalProperties":false,"required":["fulfilledAt","featureEntitlementIds","creditLotIds"],"properties":{"fulfilledAt":{"type":"string","format":"date-time"},"featureEntitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"creditLotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},"cancellation":{"type":"object","additionalProperties":false,"required":["kind","effectiveAt","requestedAt"],"properties":{"kind":{"type":"string","enum":["scheduled","immediate"]},"effectiveAt":{"type":"string","format":"date-time"},"requestedAt":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","failureCode","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["failed","conflicted","expired"]},"providerCheckoutRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"providerPaymentRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"failureCode":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}}]}'));
var PersonalCommerceAddonOrderEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["order"],"properties":{"order":{"oneOf":[{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["pending"]},"providerCheckoutRef":{"type":"null"},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["open"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["provider_confirmed"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["fulfilled"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"object","additionalProperties":false,"required":["fulfilledAt","featureEntitlementIds","creditLotIds"],"properties":{"fulfilledAt":{"type":"string","format":"date-time"},"featureEntitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"creditLotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},"cancellation":{"type":"object","additionalProperties":false,"required":["kind","effectiveAt","requestedAt"],"properties":{"kind":{"type":"string","enum":["scheduled","immediate"]},"effectiveAt":{"type":"string","format":"date-time"},"requestedAt":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","failureCode","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["failed","conflicted","expired"]},"providerCheckoutRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"providerPaymentRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"failureCode":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}}]},"duplicate":{"type":"boolean"}}}}}'));
var CreatePersonalCommerceAddonOrderRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["appId","addonRevisionId","quantity","commerceContext"],"properties":{"appId":{"type":"string","minLength":1,"maxLength":256},"environment":{"type":"string","enum":["test","production"]},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"quantity":{"type":"integer","minimum":1,"maximum":100},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var CreatePersonalCommerceAddonOrderCheckoutRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["acceptedTermsDigest","returnUrl","commerceContext"],"properties":{"acceptedTermsDigest":{"type":"string","minLength":1,"maxLength":256},"returnUrl":{"type":"string","format":"uri"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var CompletePersonalCommerceAddonOrderCheckoutRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["checkoutRef","commerceContext"],"properties":{"checkoutRef":{"type":"string","minLength":1,"maxLength":256},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var PersonalCommerceAddonPaymentSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["providerPaymentRef","providerCheckoutRef","amount","status","paidAt"],"properties":{"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"status":{"type":"string","enum":["succeeded","failed"]},"paidAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]}}}'));
var PersonalCommerceAddonOrderCheckoutEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["order","checkout"],"properties":{"order":{"oneOf":[{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["pending"]},"providerCheckoutRef":{"type":"null"},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["open"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["provider_confirmed"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["fulfilled"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"object","additionalProperties":false,"required":["fulfilledAt","featureEntitlementIds","creditLotIds"],"properties":{"fulfilledAt":{"type":"string","format":"date-time"},"featureEntitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"creditLotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},"cancellation":{"type":"object","additionalProperties":false,"required":["kind","effectiveAt","requestedAt"],"properties":{"kind":{"type":"string","enum":["scheduled","immediate"]},"effectiveAt":{"type":"string","format":"date-time"},"requestedAt":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","failureCode","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["failed","conflicted","expired"]},"providerCheckoutRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"providerPaymentRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"failureCode":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}}]},"checkout":{"type":"object","additionalProperties":false,"required":["providerCheckoutRef","checkoutUrl","status","amount"],"properties":{"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"checkoutUrl":{"type":"string","format":"uri-reference"},"status":{"type":"string","enum":["open"]},"amount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}}}}}}}}'));
var PersonalCommerceAddonOrderCompletionEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["order","payment"],"properties":{"order":{"oneOf":[{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["pending"]},"providerCheckoutRef":{"type":"null"},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["open"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"null"},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["provider_confirmed"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["fulfilled"]},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"object","additionalProperties":false,"required":["fulfilledAt","featureEntitlementIds","creditLotIds"],"properties":{"fulfilledAt":{"type":"string","format":"date-time"},"featureEntitlementIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}},"creditLotIds":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256}}}},"cancellation":{"type":"object","additionalProperties":false,"required":["kind","effectiveAt","requestedAt"],"properties":{"kind":{"type":"string","enum":["scheduled","immediate"]},"effectiveAt":{"type":"string","format":"date-time"},"requestedAt":{"type":"string","format":"date-time"}}}}},{"type":"object","additionalProperties":false,"required":["id","scope","customerWorkspaceId","customerId","payer","addonId","addonRevisionId","revision","quantity","interval","occurrence","price","total","benefits","eligibility","standalone","expiry","termsDigest","createdAt","acceptedAt","status","providerCheckoutRef","providerPaymentRef","failureCode","fulfillment"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","profileId","customerId"],"properties":{"kind":{"type":"string","enum":["personal"]},"profileId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId","customerKind"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]},"addonId":{"type":"string","minLength":1,"maxLength":256},"addonRevisionId":{"type":"string","minLength":1,"maxLength":256},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"quantity":{"type":"integer","minimum":1,"maximum":100},"interval":{"type":["string","null"],"enum":["one_time","month","year",null]},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"total":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"termsDigest":{"type":"string","minLength":1,"maxLength":256},"createdAt":{"type":"string","format":"date-time"},"acceptedAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]},"status":{"type":"string","enum":["failed","conflicted","expired"]},"providerCheckoutRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"providerPaymentRef":{"oneOf":[{"type":"string","minLength":1,"maxLength":256},{"type":"null"}]},"failureCode":{"type":"string","minLength":1,"maxLength":256},"fulfillment":{"type":"null"}}}]},"payment":{"type":"object","additionalProperties":false,"required":["providerPaymentRef","providerCheckoutRef","amount","status","paidAt"],"properties":{"providerPaymentRef":{"type":"string","minLength":1,"maxLength":256},"providerCheckoutRef":{"type":"string","minLength":1,"maxLength":256},"amount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"status":{"type":"string","enum":["succeeded","failed"]},"paidAt":{"oneOf":[{"type":"string","format":"date-time"},{"type":"null"}]}}}}}}}'));
var ChangePersonalCommerceSubscriptionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["effectiveAt"],"properties":{"planKey":{"type":"string"},"addOns":{"type":"array","items":{"type":"string"}},"quantity":{"type":"integer","minimum":1,"maximum":100},"effectiveAt":{"type":"string","enum":["now","renewal"]},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var PersonalSubscriptionChangeAuthorizationRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["termsDigest","expectedSubscriptionRevision"],"properties":{"termsDigest":{"type":"string","minLength":1},"expectedSubscriptionRevision":{"type":"integer","minimum":1},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var CreatePersonalCommercePortalSessionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["appId","returnUrl"],"properties":{"appId":{"type":"string"},"returnUrl":{"type":"string","format":"uri"},"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var CancelPersonalCommerceSubscriptionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":[],"properties":{"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}},"retainedCustomerId":{"type":"string","minLength":1,"maxLength":256}}}'));
var ResumePersonalCommerceSubscriptionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":[],"properties":{"commerceContext":{"type":"object","additionalProperties":false,"required":["target","payer"],"properties":{"target":{"type":"object","additionalProperties":false,"required":["scope","customerWorkspaceId"],"properties":{"scope":{"type":"object","additionalProperties":false,"required":["workspaceId","appId","environmentId"],"properties":{"workspaceId":{"type":"string","minLength":1,"maxLength":256},"appId":{"type":"string","minLength":1,"maxLength":256},"environmentId":{"type":"string","minLength":1,"maxLength":256}}},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256}}},"payer":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["personal"]},"customerId":{"type":"string","minLength":1,"maxLength":256}}},{"type":"object","additionalProperties":false,"required":["kind","customerWorkspaceId","customerId"],"properties":{"kind":{"type":"string","enum":["workspace"]},"customerWorkspaceId":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"customerKind":{"type":"string","enum":["individual","organization"]}}}]}}}}}'));
var AppCustomerWorkspaceActionDefinitionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}'));
var AppCustomerWorkspaceRoleDefinitionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}'));
var AppCustomerWorkspaceRoleDelegationSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}'));
var AppCustomerWorkspaceRoleReferenceSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}'));
var AppCustomerWorkspaceLimitSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}'));
var AppCustomerWorkspaceSettingValueSchema = readRuntimeSchema(JSON.parse('{"type":["string","number","boolean"]}'));
var AppCustomerWorkspaceSettingValuesSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":{"type":["string","number","boolean"]}}'));
function decodeAppCustomerWorkspaceSettingValues(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceSettingValuesSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceSettingDefinitionSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}'));
var AppCustomerWorkspaceEffectiveSettingSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["value","source","revision","ceiling"],"properties":{"value":{"type":["string","number","boolean"]},"source":{"type":"string","enum":["app_default","plan","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"ceiling":{"type":["number","null"]}}}'));
var AppCustomerWorkspaceEnvironmentContextSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","name","status","workspaceCreation"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string"},"status":{"type":"string","enum":["active","suspended","retired"]},"workspaceCreation":{"type":"object","additionalProperties":false,"required":["allowed","total","owned","totalLimit","ownedLimit","policyRevision"],"properties":{"allowed":{"type":"boolean"},"total":{"type":"integer","minimum":0,"maximum":9007199254740991},"owned":{"type":"integer","minimum":0,"maximum":9007199254740991},"totalLimit":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedLimit":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991}}}}}'));
var AppCustomerWorkspaceConfigurationSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspaceId","workspaceVersion","policyRevision","grandfatheredOverLimit","counts","limits","definitions","overrides","values"],"properties":{"workspaceId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"workspaceVersion":{"type":"integer","minimum":1,"maximum":9007199254740991},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"grandfatheredOverLimit":{"type":"boolean"},"counts":{"type":"object","additionalProperties":false,"required":["total","owned","seats"],"properties":{"total":{"type":"integer","minimum":0,"maximum":9007199254740991},"owned":{"type":"integer","minimum":0,"maximum":9007199254740991},"seats":{"type":"integer","minimum":0,"maximum":9007199254740991}}},"limits":{"type":"object","additionalProperties":false,"required":["total","owned","seats"],"properties":{"total":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"owned":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"seats":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"definitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"overrides":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"values":{"type":"object","additionalProperties":{"type":"object","additionalProperties":false,"required":["value","source","revision","ceiling"],"properties":{"value":{"type":["string","number","boolean"]},"source":{"type":"string","enum":["app_default","plan","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"ceiling":{"type":["number","null"]}}}}}}'));
var AppCustomerWorkspaceConfigurationEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["configuration"],"properties":{"configuration":{"type":"object","additionalProperties":false,"required":["workspaceId","workspaceVersion","policyRevision","grandfatheredOverLimit","counts","limits","definitions","overrides","values"],"properties":{"workspaceId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"workspaceVersion":{"type":"integer","minimum":1,"maximum":9007199254740991},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"grandfatheredOverLimit":{"type":"boolean"},"counts":{"type":"object","additionalProperties":false,"required":["total","owned","seats"],"properties":{"total":{"type":"integer","minimum":0,"maximum":9007199254740991},"owned":{"type":"integer","minimum":0,"maximum":9007199254740991},"seats":{"type":"integer","minimum":0,"maximum":9007199254740991}}},"limits":{"type":"object","additionalProperties":false,"required":["total","owned","seats"],"properties":{"total":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"owned":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"seats":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"definitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"overrides":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"values":{"type":"object","additionalProperties":{"type":"object","additionalProperties":false,"required":["value","source","revision","ceiling"],"properties":{"value":{"type":["string","number","boolean"]},"source":{"type":"string","enum":["app_default","plan","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"ceiling":{"type":["number","null"]}}}}}},"replayed":{"type":"boolean"}}}'));
function decodeAppCustomerWorkspaceConfigurationEnvelope(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceConfigurationEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var CreateAppCustomerWorkspaceRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["environmentId","displayName"],"properties":{"environmentId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"displayName":{"type":"string","minLength":1,"maxLength":160},"expectedPolicyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var CreateExternalAppCustomerWorkspaceRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["displayName"],"properties":{"displayName":{"type":"string","minLength":1,"maxLength":160},"expectedPolicyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var UpdateAppCustomerWorkspaceConfigurationRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["overrides","expectedVersion","expectedPolicyRevision"],"properties":{"overrides":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"expectedVersion":{"type":"integer","minimum":1,"maximum":9007199254740991},"expectedPolicyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var CustomerWorkspacePolicyDocumentSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspaceCounts","seats","settingDefinitions","settingDefaults"],"properties":{"workspaceCounts":{"type":"object","additionalProperties":false,"required":["totalPerProfile","ownedPerProfile"],"properties":{"totalPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"seats":{"type":"object","additionalProperties":false,"required":["defaultSeats","hardCeiling","invitationSeatPolicy"],"properties":{"defaultSeats":{"type":"integer","minimum":1,"maximum":9007199254740991},"hardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"invitationSeatPolicy":{"type":"string","enum":["reserve_on_pending","reserve_on_acceptance"]},"suspendedSeatBehavior":{"type":"string","enum":["retain","release"]}}},"settingDefinitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"settingDefaults":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}}}'));
function decodeCustomerWorkspacePolicyDocument(value) {
  const result = validateRuntimeSchema(CustomerWorkspacePolicyDocumentSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var CustomerWorkspacePolicyHeadSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["draftVersion","activeRevision","draft","published"],"properties":{"draftVersion":{"type":"integer","minimum":1,"maximum":9007199254740991},"activeRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"draft":{"type":"object","additionalProperties":false,"required":["workspaceCounts","seats","settingDefinitions","settingDefaults"],"properties":{"workspaceCounts":{"type":"object","additionalProperties":false,"required":["totalPerProfile","ownedPerProfile"],"properties":{"totalPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"seats":{"type":"object","additionalProperties":false,"required":["defaultSeats","hardCeiling","invitationSeatPolicy"],"properties":{"defaultSeats":{"type":"integer","minimum":1,"maximum":9007199254740991},"hardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"invitationSeatPolicy":{"type":"string","enum":["reserve_on_pending","reserve_on_acceptance"]},"suspendedSeatBehavior":{"type":"string","enum":["retain","release"]}}},"settingDefinitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"settingDefaults":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}}},"published":{"type":"object","additionalProperties":false,"required":["revision","policy","publishedAt"],"properties":{"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"policy":{"type":"object","additionalProperties":false,"required":["workspaceCounts","seats","settingDefinitions","settingDefaults"],"properties":{"workspaceCounts":{"type":"object","additionalProperties":false,"required":["totalPerProfile","ownedPerProfile"],"properties":{"totalPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"seats":{"type":"object","additionalProperties":false,"required":["defaultSeats","hardCeiling","invitationSeatPolicy"],"properties":{"defaultSeats":{"type":"integer","minimum":1,"maximum":9007199254740991},"hardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"invitationSeatPolicy":{"type":"string","enum":["reserve_on_pending","reserve_on_acceptance"]},"suspendedSeatBehavior":{"type":"string","enum":["retain","release"]}}},"settingDefinitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"settingDefaults":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}}},"publishedAt":{"type":["string","null"],"format":"date-time"}}}}}'));
var CustomerWorkspacePolicyEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["policy"],"properties":{"policy":{"type":"object","additionalProperties":false,"required":["draftVersion","activeRevision","draft","published"],"properties":{"draftVersion":{"type":"integer","minimum":1,"maximum":9007199254740991},"activeRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"draft":{"type":"object","additionalProperties":false,"required":["workspaceCounts","seats","settingDefinitions","settingDefaults"],"properties":{"workspaceCounts":{"type":"object","additionalProperties":false,"required":["totalPerProfile","ownedPerProfile"],"properties":{"totalPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"seats":{"type":"object","additionalProperties":false,"required":["defaultSeats","hardCeiling","invitationSeatPolicy"],"properties":{"defaultSeats":{"type":"integer","minimum":1,"maximum":9007199254740991},"hardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"invitationSeatPolicy":{"type":"string","enum":["reserve_on_pending","reserve_on_acceptance"]},"suspendedSeatBehavior":{"type":"string","enum":["retain","release"]}}},"settingDefinitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"settingDefaults":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}}},"published":{"type":"object","additionalProperties":false,"required":["revision","policy","publishedAt"],"properties":{"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"policy":{"type":"object","additionalProperties":false,"required":["workspaceCounts","seats","settingDefinitions","settingDefaults"],"properties":{"workspaceCounts":{"type":"object","additionalProperties":false,"required":["totalPerProfile","ownedPerProfile"],"properties":{"totalPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"seats":{"type":"object","additionalProperties":false,"required":["defaultSeats","hardCeiling","invitationSeatPolicy"],"properties":{"defaultSeats":{"type":"integer","minimum":1,"maximum":9007199254740991},"hardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"invitationSeatPolicy":{"type":"string","enum":["reserve_on_pending","reserve_on_acceptance"]},"suspendedSeatBehavior":{"type":"string","enum":["retain","release"]}}},"settingDefinitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"settingDefaults":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}}},"publishedAt":{"type":["string","null"],"format":"date-time"}}}}},"replayed":{"type":"boolean"}}}'));
function decodeCustomerWorkspacePolicyEnvelope(value) {
  const result = validateRuntimeSchema(CustomerWorkspacePolicyEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var UpdateCustomerWorkspacePolicyDraftRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["policy","expectedVersion"],"properties":{"policy":{"type":"object","additionalProperties":false,"required":["workspaceCounts","seats","settingDefinitions","settingDefaults"],"properties":{"workspaceCounts":{"type":"object","additionalProperties":false,"required":["totalPerProfile","ownedPerProfile"],"properties":{"totalPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedPerProfile":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]}}},"seats":{"type":"object","additionalProperties":false,"required":["defaultSeats","hardCeiling","invitationSeatPolicy"],"properties":{"defaultSeats":{"type":"integer","minimum":1,"maximum":9007199254740991},"hardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"invitationSeatPolicy":{"type":"string","enum":["reserve_on_pending","reserve_on_acceptance"]},"suspendedSeatBehavior":{"type":"string","enum":["retain","release"]}}},"settingDefinitions":{"type":"array","items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["string"]},"defaultValue":{"type":"string"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"minLength":{"type":"integer","minimum":0,"maximum":9007199254740991},"maxLength":{"type":"integer","minimum":0,"maximum":9007199254740991}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["integer"]},"defaultValue":{"type":"integer"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"integer"},"max":{"type":"integer"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["number"]},"defaultValue":{"type":"number"},"constraints":{"type":"object","additionalProperties":false,"required":[],"properties":{"min":{"type":"number"},"max":{"type":"number"}}}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["boolean"]},"defaultValue":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["key","scope","overridePolicy","revision","kind","defaultValue","values"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{0,63}$"},"scope":{"type":"string","enum":["app","workspace"]},"overridePolicy":{"type":"string","enum":["fixed","workspace_override"]},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"kind":{"type":"string","enum":["enum"]},"defaultValue":{"type":"string"},"values":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}}}}]}},"settingDefaults":{"type":"object","additionalProperties":{"type":["string","number","boolean"]}},"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}}}},"expectedVersion":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var PublishCustomerWorkspacePolicyRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["expectedVersion"],"properties":{"expectedVersion":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var AppCustomerWorkspaceSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","displayName","version","lifecycle","isDefault","app","environment","membership","createdAt","updatedAt"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"displayName":{"type":"string","minLength":1,"maxLength":160},"version":{"type":"integer","minimum":1},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"isDefault":{"type":"boolean"},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"environment":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"createdAt":{"type":"string","format":"date-time"},"updatedAt":{"type":"string","format":"date-time"}}}'));
var AppCustomerWorkspaceListEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspaces"],"properties":{"workspaces":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","displayName","version","lifecycle","isDefault","app","environment","membership","createdAt","updatedAt"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"displayName":{"type":"string","minLength":1,"maxLength":160},"version":{"type":"integer","minimum":1},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"isDefault":{"type":"boolean"},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"environment":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"createdAt":{"type":"string","format":"date-time"},"updatedAt":{"type":"string","format":"date-time"}}}},"nextCursor":{"type":["string","null"]},"environments":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","name","status","workspaceCreation"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string"},"status":{"type":"string","enum":["active","suspended","retired"]},"workspaceCreation":{"type":"object","additionalProperties":false,"required":["allowed","total","owned","totalLimit","ownedLimit","policyRevision"],"properties":{"allowed":{"type":"boolean"},"total":{"type":"integer","minimum":0,"maximum":9007199254740991},"owned":{"type":"integer","minimum":0,"maximum":9007199254740991},"totalLimit":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"ownedLimit":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991}}}}}}}}'));
function decodeAppCustomerWorkspaceListEnvelope(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceListEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspace"],"properties":{"workspace":{"type":"object","additionalProperties":false,"required":["id","displayName","version","lifecycle","isDefault","app","environment","membership","createdAt","updatedAt"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"displayName":{"type":"string","minLength":1,"maxLength":160},"version":{"type":"integer","minimum":1},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"isDefault":{"type":"boolean"},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"environment":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"createdAt":{"type":"string","format":"date-time"},"updatedAt":{"type":"string","format":"date-time"}}},"replayed":{"type":"boolean"}}}'));
function decodeAppCustomerWorkspaceEnvelope(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var RenameAppCustomerWorkspaceRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["displayName","expectedVersion"],"properties":{"displayName":{"type":"string","minLength":1,"maxLength":160},"expectedVersion":{"type":"integer","minimum":1}}}'));
var AppCustomerWorkspaceErrorEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["error"],"properties":{"error":{"type":"string"},"workspace":{"type":"object","additionalProperties":false,"required":["id","displayName","version","lifecycle","isDefault","app","environment","membership","createdAt","updatedAt"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"displayName":{"type":"string","minLength":1,"maxLength":160},"version":{"type":"integer","minimum":1},"lifecycle":{"type":"string","enum":["active","suspended","closed"]},"isDefault":{"type":"boolean"},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"environment":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1}}},"membership":{"type":"object","additionalProperties":false,"required":["ownership","status"],"properties":{"ownership":{"type":"string","enum":["owner","member"]},"status":{"type":"string","enum":["active","suspended","revoked"]}}},"createdAt":{"type":"string","format":"date-time"},"updatedAt":{"type":"string","format":"date-time"}}}}}'));
var AppCustomerWorkspaceMemberSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","workspaceId","status","ownership","lifecycleReason","roleAssignments","version","isCurrentActor"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"status":{"type":"string","enum":["active","suspended","revoked"]},"ownership":{"type":"string","enum":["owner","member"]},"lifecycleReason":{"type":"string","enum":["bootstrap","app_authority_suspension","customer_suspension","ownership_transfer","customer_departure","customer_removal","privacy_revocation","forced_source_revocation","recovery_hold"]},"roleAssignments":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["membershipId","role","policyRevision","version"],"properties":{"membershipId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"role":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}},"version":{"type":"integer","minimum":1},"displayLabel":{"type":"string"},"isCurrentActor":{"type":"boolean"}}}'));
var AppCustomerWorkspaceMemberListResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["members","nextCursor","workspaceVersion","policyRevision"],"properties":{"members":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","workspaceId","status","ownership","lifecycleReason","roleAssignments","version","isCurrentActor"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"status":{"type":"string","enum":["active","suspended","revoked"]},"ownership":{"type":"string","enum":["owner","member"]},"lifecycleReason":{"type":"string","enum":["bootstrap","app_authority_suspension","customer_suspension","ownership_transfer","customer_departure","customer_removal","privacy_revocation","forced_source_revocation","recovery_hold"]},"roleAssignments":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["membershipId","role","policyRevision","version"],"properties":{"membershipId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"role":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}},"version":{"type":"integer","minimum":1},"displayLabel":{"type":"string"},"isCurrentActor":{"type":"boolean"}}}},"nextCursor":{"type":["string","null"]},"workspaceVersion":{"type":"integer"},"policyRevision":{"type":"integer"}}}'));
function decodeAppCustomerWorkspaceMemberListResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceMemberListResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceInvitationSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","workspaceId","recipient","requestedRoles","status","reservation","expiresAt","version"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"recipient":{"type":"object","additionalProperties":false,"required":["kind","maskedEmail"],"properties":{"kind":{"type":"string","enum":["email"]},"maskedEmail":{"type":"string"}}},"requestedRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"status":{"type":"string","enum":["pending","accepted","declined","revoked","expired"]},"reservation":{"type":"string","enum":["none","pending","consumed","released"]},"expiresAt":{"type":"string","format":"date-time"},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var AppCustomerWorkspaceInvitationResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["invitation"],"properties":{"invitation":{"type":"object","additionalProperties":false,"required":["id","workspaceId","recipient","requestedRoles","status","reservation","expiresAt","version"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"recipient":{"type":"object","additionalProperties":false,"required":["kind","maskedEmail"],"properties":{"kind":{"type":"string","enum":["email"]},"maskedEmail":{"type":"string"}}},"requestedRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"status":{"type":"string","enum":["pending","accepted","declined","revoked","expired"]},"reservation":{"type":"string","enum":["none","pending","consumed","released"]},"expiresAt":{"type":"string","format":"date-time"},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}},"replayed":{"type":"boolean"}}}'));
function decodeAppCustomerWorkspaceInvitationResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceInvitationResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceInvitationPreviewResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["invitation","context"],"properties":{"invitation":{"type":"object","additionalProperties":false,"required":["id","workspaceId","recipient","requestedRoles","status","reservation","expiresAt","version"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"recipient":{"type":"object","additionalProperties":false,"required":["kind","maskedEmail"],"properties":{"kind":{"type":"string","enum":["email"]},"maskedEmail":{"type":"string"}}},"requestedRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"status":{"type":"string","enum":["pending","accepted","declined","revoked","expired"]},"reservation":{"type":"string","enum":["none","pending","consumed","released"]},"expiresAt":{"type":"string","format":"date-time"},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}},"context":{"type":"object","additionalProperties":false,"required":["workspace","app","environment","connectionId"],"properties":{"workspace":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1,"maxLength":160}}},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1,"maxLength":160}}},"environment":{"type":"string","enum":["test","production"]},"connectionId":{"oneOf":[{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9._:-]+$"},{"type":"null"}]}}}}}'));
function decodeAppCustomerWorkspaceInvitationPreviewResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceInvitationPreviewResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceInvitationListResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["invitations","nextCursor","workspaceVersion"],"properties":{"invitations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","workspaceId","recipient","requestedRoles","status","reservation","expiresAt","version"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"recipient":{"type":"object","additionalProperties":false,"required":["kind","maskedEmail"],"properties":{"kind":{"type":"string","enum":["email"]},"maskedEmail":{"type":"string"}}},"requestedRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"status":{"type":"string","enum":["pending","accepted","declined","revoked","expired"]},"reservation":{"type":"string","enum":["none","pending","consumed","released"]},"expiresAt":{"type":"string","format":"date-time"},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}},"nextCursor":{"type":["string","null"]},"workspaceVersion":{"type":"integer"}}}'));
function decodeAppCustomerWorkspaceInvitationListResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceInvitationListResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceMemberResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["member","workspaceVersion"],"properties":{"member":{"type":"object","additionalProperties":false,"required":["id","workspaceId","status","ownership","lifecycleReason","roleAssignments","version","isCurrentActor"],"properties":{"id":{"type":"string"},"workspaceId":{"type":"string"},"status":{"type":"string","enum":["active","suspended","revoked"]},"ownership":{"type":"string","enum":["owner","member"]},"lifecycleReason":{"type":"string","enum":["bootstrap","app_authority_suspension","customer_suspension","ownership_transfer","customer_departure","customer_removal","privacy_revocation","forced_source_revocation","recovery_hold"]},"roleAssignments":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["membershipId","role","policyRevision","version"],"properties":{"membershipId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"role":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}},"version":{"type":"integer","minimum":1},"displayLabel":{"type":"string"},"isCurrentActor":{"type":"boolean"}}},"workspaceVersion":{"type":"integer"},"replayed":{"type":"boolean"}}}'));
function decodeAppCustomerWorkspaceMemberResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceMemberResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceInvitationPreviewRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["token"],"properties":{"token":{"type":"string","minLength":16}}}'));
var AppCustomerWorkspaceInvitationMutationRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"properties":{"token":{"type":"string"},"expectedInvitationVersion":{"type":"integer","minimum":1}}}'));
var AppCustomerWorkspaceRoleCatalogueResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["actions","appRoles","delegation","localRoles","nextCursor","workspaceVersion","policyRevision"],"properties":{"actions":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":false,"required":["key","label","revision"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"access":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}}}},"appRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","revision","lifecycle"],"properties":{"key":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"lifecycle":{"type":"string","enum":["draft","published","deprecated"]}}}},"delegation":{"type":"object","additionalProperties":false,"required":["enabled","actionKeys","roleKeys"],"properties":{"enabled":{"type":"boolean"},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"roleKeys":{"type":"array","maxItems":128,"items":{"type":"string","pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}},"localRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["workspaceId","key","label","actionKeys","lifecycle","policyRevision","version"],"properties":{"workspaceId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"key":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"lifecycle":{"type":"string","enum":["published","deprecated"]},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}},"nextCursor":{"type":["string","null"]},"workspaceVersion":{"type":"integer"},"policyRevision":{"type":"integer"}}}'));
function decodeAppCustomerWorkspaceRoleCatalogueResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceRoleCatalogueResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceRoleResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["role","workspaceVersion"],"properties":{"role":{"type":"object","additionalProperties":false,"required":["workspaceId","key","label","actionKeys","lifecycle","policyRevision","version"],"properties":{"workspaceId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"key":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"lifecycle":{"type":"string","enum":["published","deprecated"]},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}},"workspaceVersion":{"type":"integer"},"replayed":{"type":"boolean"}}}'));
function decodeAppCustomerWorkspaceRoleResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceRoleResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCustomerWorkspaceSeatResponseSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["seatState","workspaceVersion","policyRevision"],"properties":{"seatState":{"type":"object","additionalProperties":false,"required":["counted","reserved","effectiveLimit","source","limits","grandfatheredOverLimit"],"properties":{"counted":{"type":"integer","minimum":0,"maximum":9007199254740991},"reserved":{"type":"integer","minimum":0,"maximum":9007199254740991},"effectiveLimit":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"source":{"type":"string","enum":["app_default","workspace_override","verified_commerce","app_hard_ceiling"]},"limits":{"type":"object","additionalProperties":false,"required":["appDefault","appHardCeiling","workspaceOperatingLimit","verifiedCommerceCapacity"],"properties":{"appDefault":{"type":"integer","minimum":1,"maximum":9007199254740991},"appHardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"workspaceOperatingLimit":{"oneOf":[{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},{"type":"null"}]},"verifiedCommerceCapacity":{"oneOf":[{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},{"type":"null"}]}}},"grandfatheredOverLimit":{"type":"boolean"}}},"workspaceVersion":{"type":"integer"},"policyRevision":{"type":"integer"}}}'));
function decodeAppCustomerWorkspaceSeatResponse(value) {
  const result = validateRuntimeSchema(AppCustomerWorkspaceSeatResponseSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var CustomerWorkspaceRolePermissionDecisionSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","allowed","actionKey","roleRevision","source"],"properties":{"kind":{"type":"string","enum":["role_permission"]},"allowed":{"type":"boolean","enum":[true]},"actionKey":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"roleRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"source":{"type":"string","enum":["app","workspace"]}}},{"type":"object","additionalProperties":false,"required":["kind","allowed","actionKey","reason","roleRevision"],"properties":{"kind":{"type":"string","enum":["role_permission"]},"allowed":{"type":"boolean","enum":[false]},"actionKey":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"reason":{"type":"string","enum":["unknown_action","unknown_role","deprecated_role","role_not_assigned","customization_disabled","outside_delegation_ceiling"]},"roleRevision":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}'));
function decodeCustomerWorkspaceRolePermissionDecision(value) {
  const result = validateRuntimeSchema(CustomerWorkspaceRolePermissionDecisionSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var WorkspaceAccessRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["actionKey"],"properties":{"actionKey":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"requestedUnits":{"type":"integer","minimum":1,"maximum":9007199254740991},"expectedRevision":{"type":"object","additionalProperties":false,"required":["membership","role","entitlement","configuration"],"properties":{"membership":{"type":"integer","minimum":1,"maximum":9007199254740991},"role":{"type":"integer","minimum":1,"maximum":9007199254740991},"entitlement":{"type":"integer","minimum":1,"maximum":9007199254740991},"configuration":{"type":"integer","minimum":1,"maximum":9007199254740991}}}}}'));
function decodeWorkspaceAccessRequest(value) {
  const result = validateRuntimeSchema(WorkspaceAccessRequestSchema, value, { mode: "reject" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var WorkspaceAccessDecisionSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["allowed","workspaceId","actionKey","revision","evaluatedAt","freshUntil"],"properties":{"allowed":{"type":"boolean","enum":[true]},"workspaceId":{"type":"string"},"actionKey":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"featureKey":{"type":"string"},"meterKey":{"type":"string"},"revision":{"type":"object","additionalProperties":false,"required":["membership","role","entitlement","configuration"],"properties":{"membership":{"type":"integer","minimum":1,"maximum":9007199254740991},"role":{"type":"integer","minimum":1,"maximum":9007199254740991},"entitlement":{"type":"integer","minimum":1,"maximum":9007199254740991},"configuration":{"type":"integer","minimum":1,"maximum":9007199254740991}}},"evaluatedAt":{"type":"string","format":"date-time"},"freshUntil":{"type":["string","null"],"format":"date-time"},"effective":{"type":"object","additionalProperties":false,"required":["value","source","sourceRevision","ceiling","expiresAt"],"properties":{"value":{"oneOf":[{"type":["boolean","number","string"]},{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":0,"maximum":9007199254740991}}}]}]},"source":{"type":"string","enum":["plan","subscription","complimentary","addon","app_default","workspace_override"]},"sourceRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"ceiling":{"type":["number","null"]},"expiresAt":{"type":["string","null"],"format":"date-time"}}},"grandfathered":{"type":"boolean"}}},{"type":"object","additionalProperties":false,"required":["allowed","workspaceId","actionKey","revision","evaluatedAt","freshUntil","reason"],"properties":{"allowed":{"type":"boolean","enum":[false]},"workspaceId":{"type":"string"},"actionKey":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"featureKey":{"type":"string"},"meterKey":{"type":"string"},"revision":{"type":"object","additionalProperties":false,"required":["membership","role","entitlement","configuration"],"properties":{"membership":{"type":"integer","minimum":1,"maximum":9007199254740991},"role":{"type":"integer","minimum":1,"maximum":9007199254740991},"entitlement":{"type":"integer","minimum":1,"maximum":9007199254740991},"configuration":{"type":"integer","minimum":1,"maximum":9007199254740991}}},"evaluatedAt":{"type":"string","format":"date-time"},"freshUntil":{"type":["string","null"],"format":"date-time"},"effective":{"type":"object","additionalProperties":false,"required":["value","source","sourceRevision","ceiling","expiresAt"],"properties":{"value":{"oneOf":[{"type":["boolean","number","string"]},{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":0,"maximum":9007199254740991}}}]}]},"source":{"type":"string","enum":["plan","subscription","complimentary","addon","app_default","workspace_override"]},"sourceRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"ceiling":{"type":["number","null"]},"expiresAt":{"type":["string","null"],"format":"date-time"}}},"grandfathered":{"type":"boolean"},"reason":{"type":"string","enum":["invalid_scope","workspace_inactive","membership_inactive","action_not_assigned","feature_not_entitled","quota_exhausted","stale_revision","action_unconfigured","entitlement_unpaid","entitlement_expired","cross_scope","unknown_revision","configuration_conflict"]}}}]}'));
function decodeWorkspaceAccessDecision(value) {
  const result = validateRuntimeSchema(WorkspaceAccessDecisionSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCommercePlanRevisionEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["id","planId","revision","status","features","includedMeters","price","interval","trialDays","metadata","createdAt","publishedAt","occurrence"],"properties":{"features":{"type":"object","additionalProperties":{"type":["boolean","number","string"]}},"includedMeters":{"type":"object","additionalProperties":{"type":["integer","null"],"minimum":0}},"featureTypes":{"type":"object","additionalProperties":{"type":"string","enum":["boolean","number","string"]}},"meterAllowances":{"type":"object","additionalProperties":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":0,"maximum":9007199254740991}}}]}},"seatAllowance":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"settings":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["key","value"],"properties":{"key":{"type":"string","minLength":1,"maxLength":128},"value":{"type":["boolean","number","string"]},"ceiling":{"type":"number"}}}},"trialDays":{"type":"integer","minimum":0,"maximum":365},"id":{"type":"string"},"planId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["draft","published","retired"]},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"metadata":{"type":"object","additionalProperties":{"type":"string"}},"createdAt":{"type":"string","format":"date-time"},"publishedAt":{"type":["string","null"],"format":"date-time"},"validationPolicyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"periodicAllowances":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["paid_subscription_period"]},"meterKey":{"type":"string","minLength":1,"maxLength":128},"unit":{"type":"string","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units","cadence"],"properties":{"kind":{"type":"string","enum":["complimentary_calendar_period"]},"meterKey":{"type":"string","minLength":1,"maxLength":128},"unit":{"type":"string","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991},"cadence":{"type":"string","enum":["month","year"]}}}]}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}}}'));
function decodeAppCommercePlanRevisionEnvelope(value) {
  const result = validateRuntimeSchema(AppCommercePlanRevisionEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCommerceAddonRecordEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["id","catalogId","key","name","description","price","interval","active","features","entitlementDuration","createdAt","occurrence"],"properties":{"id":{"type":"string"},"catalogId":{"type":"string"},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"name":{"type":"string","minLength":1,"maxLength":240},"description":{"type":"string","maxLength":2000},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"active":{"type":"boolean"},"features":{"type":"object","additionalProperties":{"type":["boolean","number","string"]}},"entitlementDuration":{"type":"string","enum":["period","indefinite"]},"createdAt":{"type":"string","format":"date-time"},"currentRevisionId":{"type":["string","null"]},"revisions":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","addonId","revision","status","price","interval","benefits","expiry","eligibility","standalone","createdAt","publishedAt","occurrence"],"properties":{"id":{"type":"string"},"addonId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["draft","published","retired"]},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"createdAt":{"type":"string","format":"date-time"},"publishedAt":{"type":["string","null"],"format":"date-time"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}}}'));
function decodeAppCommerceAddonRecordEnvelope(value) {
  const result = validateRuntimeSchema(AppCommerceAddonRecordEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCommerceAddonRevisionEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["id","addonId","revision","status","price","interval","benefits","expiry","eligibility","standalone","createdAt","publishedAt","occurrence"],"properties":{"id":{"type":"string"},"addonId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["draft","published","retired"]},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"createdAt":{"type":"string","format":"date-time"},"publishedAt":{"type":["string","null"],"format":"date-time"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}}}'));
function decodeAppCommerceAddonRevisionEnvelope(value) {
  const result = validateRuntimeSchema(AppCommerceAddonRevisionEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var AppCommerceMeterEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["data"],"properties":{"data":{"type":"object","additionalProperties":false,"required":["id","key","name","unit","aggregation","createdAt"],"properties":{"id":{"type":"string"},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"name":{"type":"string","minLength":1,"maxLength":240},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"aggregation":{"type":"string","enum":["sum","count","last"]},"createdAt":{"type":"string","format":"date-time"}}}}}'));
function decodeAppCommerceMeterEnvelope(value) {
  const result = validateRuntimeSchema(AppCommerceMeterEnvelopeSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var DeliveryResultSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["invitationId","attempt","outcome"],"properties":{"invitationId":{"type":"string"},"attempt":{"type":"integer","minimum":1},"outcome":{"type":"string","enum":["queued","sent","retry_scheduled","terminal","replayed"]}}}'));
function decodeDeliveryResult(value) {
  const result = validateRuntimeSchema(DeliveryResultSchema, value, { mode: "project" });
  return result.ok ? result : { ok: false, error: "invalid_request" };
}
var CreateAppCustomerWorkspaceInvitationRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["recipientEmail","requestedRoles","expiresAt","expectedPolicyRevision"],"properties":{"recipientEmail":{"type":"string","format":"email"},"requestedRoles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"expiresAt":{"type":"string","format":"date-time"},"expectedPolicyRevision":{"type":"integer","minimum":1},"locale":{"type":"string","enum":["en","ar"]}}}'));
var CreateRoleDefinitionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["key","label","actionKeys","expectedVersion","expectedPolicyRevision"],"properties":{"key":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"expectedVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var UpdateRoleDefinitionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["label","actionKeys","expectedVersion","expectedWorkspaceVersion","expectedPolicyRevision"],"properties":{"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"expectedVersion":{"type":"integer","minimum":1},"expectedWorkspaceVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var OwnershipTransferRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["targetMembershipId","expectedVersion","expectedTargetMembershipVersion"],"properties":{"targetMembershipId":{"type":"string"},"expectedVersion":{"type":"integer","minimum":1},"expectedTargetMembershipVersion":{"type":"integer","minimum":1}}}'));
var OperatingLimitRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["limit","expectedVersion","expectedPolicyRevision"],"properties":{"limit":{"type":["integer","null"],"minimum":1},"expectedVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var RolePermissionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["actionKey"],"properties":{"actionKey":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}}}'));
var ReplaceMemberRolesRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["roles","expectedVersion","expectedPolicyRevision"],"properties":{"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"expectedVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var RemoveMemberRolesRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["roles","expectedVersion","expectedPolicyRevision"],"properties":{"roles":{"type":"array","maxItems":128,"items":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}},"expectedVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var VersionedInvitationCommandSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["expectedVersion"],"properties":{"expectedVersion":{"type":"integer","minimum":1}}}'));
var VersionedInvitationDeliveryCommandSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["expectedVersion","deliveryAttempt"],"properties":{"expectedVersion":{"type":"integer","minimum":1},"deliveryAttempt":{"type":"integer","minimum":1}}}'));
var VersionedMemberCommandSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["expectedVersion"],"properties":{"expectedVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var ResumeCustomerWorkspaceMemberRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["expectedVersion","expectedPolicyRevision"],"properties":{"expectedVersion":{"type":"integer","minimum":1},"expectedPolicyRevision":{"type":"integer","minimum":1}}}'));
var AddPersonalUsernameRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["username"],"properties":{"username":{"type":"string"}}}'));
var ChangePersonalUsernameRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["username"],"properties":{"username":{"type":"string"}}}'));
var RemovePersonalUsernameRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"properties":{"confirmed":{"type":"boolean"}}}'));
var PersonalConnectedAppSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["appId","appName","environment","membershipId","status","updatedAt","version"],"properties":{"appId":{"type":"string"},"appName":{"type":"string"},"environment":{"type":"string","enum":["test","production"]},"membershipId":{"type":"string"},"status":{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]},"updatedAt":{"type":"string","format":"date-time"},"version":{"type":"integer"}}}'));
var PersonalOverviewSecuritySchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["emailVerified","usernameRecoveryEligible"],"properties":{"emailVerified":{"type":"boolean"},"usernameRecoveryEligible":{"type":"boolean"}}}'));
var PersonalOverviewEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["connectedApps","email","security","username","usernameChangeAvailableAt"],"properties":{"connectedApps":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["appId","appName","environment","membershipId","status","updatedAt","version"],"properties":{"appId":{"type":"string"},"appName":{"type":"string"},"environment":{"type":"string","enum":["test","production"]},"membershipId":{"type":"string"},"status":{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]},"updatedAt":{"type":"string","format":"date-time"},"version":{"type":"integer"}}}},"email":{"type":"string"},"security":{"type":"object","additionalProperties":false,"required":["emailVerified","usernameRecoveryEligible"],"properties":{"emailVerified":{"type":"boolean"},"usernameRecoveryEligible":{"type":"boolean"}}},"username":{"type":["string","null"]},"usernameChangeAvailableAt":{"type":["string","null"],"format":"date-time"}}}'));
var PersonalProfileSchema = readRuntimeSchema(JSON.parse('{"type":"object","required":["avatar","displayName","updatedAt","version"],"properties":{"avatar":{"type":["null","object"],"required":["assetId","revision"],"properties":{"assetId":{"type":"string"},"revision":{"type":"integer","minimum":1}},"additionalProperties":false},"displayName":{"type":["null","string"],"minLength":1,"maxLength":80},"updatedAt":{"type":"string","format":"date-time"},"version":{"type":"integer","minimum":1}},"additionalProperties":false}'));
var PersonalProfileDisplayNameRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","required":["displayName","expectedVersion"],"properties":{"displayName":{"type":["null","string"],"minLength":1,"maxLength":80},"expectedVersion":{"type":"integer","minimum":1}},"additionalProperties":false}'));
var PersonalAvatarIntentSchema = readRuntimeSchema(JSON.parse('{"type":"object","required":["id","assetId","purpose","expiresAt"],"properties":{"id":{"type":"string"},"assetId":{"type":"string"},"purpose":{"type":"string","enum":["person_avatar"]},"expiresAt":{"type":"string","format":"date-time"}},"additionalProperties":true}'));
var PersonalSecurityActivitySchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["device","kind","notificationKind","occurredAt","outcome"],"properties":{"device":{"type":["string","null"]},"kind":{"type":"string","enum":["global_sign_out","high_risk","new_device","notification_delivered","notification_retry_scheduled","notification_terminal","session_logout","session_revoked"]},"notificationKind":{"type":["string","null"],"enum":["global_sign_out","high_risk","new_device","recovery_factor_changed","session_revoked",null]},"occurredAt":{"type":"string","format":"date-time"},"outcome":{"type":"string","enum":["delivered","detected","high_risk","logged_out","retry_scheduled","revoked","signed_out","suppressed","terminal"]}}}'));
var PersonalSecurityActivityEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["activities"],"properties":{"activities":{"type":"array","maxItems":100,"items":{"type":"object","additionalProperties":false,"required":["device","kind","notificationKind","occurredAt","outcome"],"properties":{"device":{"type":["string","null"]},"kind":{"type":"string","enum":["global_sign_out","high_risk","new_device","notification_delivered","notification_retry_scheduled","notification_terminal","session_logout","session_revoked"]},"notificationKind":{"type":["string","null"],"enum":["global_sign_out","high_risk","new_device","recovery_factor_changed","session_revoked",null]},"occurredAt":{"type":"string","format":"date-time"},"outcome":{"type":"string","enum":["delivered","detected","high_risk","logged_out","retry_scheduled","revoked","signed_out","suppressed","terminal"]}}}}}}'));
var PersonalSessionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["absoluteExpiresAt","authenticationMethod","createdAt","current","device","id","lastUsedAt","location","state"],"properties":{"absoluteExpiresAt":{"type":"string","format":"date-time"},"authenticationMethod":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"current":{"type":"boolean"},"device":{"type":"string"},"id":{"type":"string","pattern":"^session_[0-9A-HJKMNP-TV-Z]{26}$"},"lastUsedAt":{"type":"string","format":"date-time"},"location":{"type":["string","null"]},"state":{"type":"string","enum":["active","compromised","expired","high_risk","revoked","rotated"]}}}'));
var PersonalSessionInventoryEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["sessions"],"properties":{"sessions":{"type":"array","maxItems":100,"items":{"type":"object","additionalProperties":false,"required":["absoluteExpiresAt","authenticationMethod","createdAt","current","device","id","lastUsedAt","location","state"],"properties":{"absoluteExpiresAt":{"type":"string","format":"date-time"},"authenticationMethod":{"type":["string","null"]},"createdAt":{"type":"string","format":"date-time"},"current":{"type":"boolean"},"device":{"type":"string"},"id":{"type":"string","pattern":"^session_[0-9A-HJKMNP-TV-Z]{26}$"},"lastUsedAt":{"type":"string","format":"date-time"},"location":{"type":["string","null"]},"state":{"type":"string","enum":["active","compromised","expired","high_risk","revoked","rotated"]}}}}}}'));
var SignOutOtherSessionsRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"properties":{"confirmed":{"type":"boolean"},"locale":{"type":"string","enum":["ar","en"]}}}'));
var RevokePersonalSessionRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"properties":{"locale":{"type":"string","enum":["ar","en"]}}}'));
var ReportPersonalSessionRiskRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"properties":{"confirmed":{"type":"boolean"},"locale":{"type":"string","enum":["ar","en"]}}}'));
var PersonalUsernameEnrollmentEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["username","usernameChangeAvailableAt"],"properties":{"username":{"type":"string"},"usernameChangeAvailableAt":{"type":"string","format":"date-time"}}}'));
var PersonalUsernameChangeEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["previousUsernameReservedUntil","username","usernameChangeAvailableAt"],"properties":{"previousUsernameReservedUntil":{"type":"string","format":"date-time"},"username":{"type":"string"},"usernameChangeAvailableAt":{"type":"string","format":"date-time"}}}'));
var PersonalUsernameRemovalEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["previousUsernameReservedUntil"],"properties":{"previousUsernameReservedUntil":{"type":"string","format":"date-time"}}}'));
var PersonalWorkspaceCorrelationSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["appNames","version","workspaceId","workspaceName"],"properties":{"appNames":{"type":"array","items":{"type":"string"}},"version":{"type":"integer"},"workspaceId":{"type":"string"},"workspaceName":{"type":"string"}}}'));
var PersonalWorkspaceCorrelationListEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["correlations"],"properties":{"correlations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["appNames","version","workspaceId","workspaceName"],"properties":{"appNames":{"type":"array","items":{"type":"string"}},"version":{"type":"integer"},"workspaceId":{"type":"string"},"workspaceName":{"type":"string"}}}}}}'));
var SplitPersonalWorkspaceCorrelationRequestSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["confirmed","expectedVersion"],"properties":{"confirmed":{"type":"boolean"},"expectedVersion":{"type":"integer"}}}'));
var SplitPersonalWorkspaceCorrelationEnvelopeSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["split","version"],"properties":{"split":{"type":"boolean","enum":[true]},"version":{"type":"integer"}}}'));
var AppMembershipStatusSchema = readRuntimeSchema(JSON.parse('{"type":"string","enum":["active","deleted","invited","pending_approval","pending_consent","revoked","suspended"]}'));
var AddonRenewalProvenanceSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["invoiceRef","paymentRef","subscriptionRef","periodStart","periodEnd"],"properties":{"invoiceRef":{"type":"string","minLength":1,"maxLength":256},"paymentRef":{"type":"string","minLength":1,"maxLength":256},"subscriptionRef":{"type":"string","minLength":1,"maxLength":256},"periodStart":{"type":"string","format":"date-time"},"periodEnd":{"type":"string","format":"date-time"}}}'));
var AppCommerceReversalEntitlementSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","customerId","featureKey","value","source","startsAt","endsAt"],"properties":{"id":{"type":"string","minLength":1,"maxLength":256},"customerId":{"type":"string","minLength":1,"maxLength":256},"featureKey":{"type":"string","minLength":1,"maxLength":256},"value":{"type":["boolean","number","string"]},"source":{"type":"string","enum":["subscription","complimentary","addon"]},"startsAt":{"type":"string","format":"date-time"},"endsAt":{"type":["string","null"],"format":"date-time"}}}'));
var AppCommerceReversalAllocationSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","lotId","units"],"properties":{"kind":{"type":"string","enum":["credit_lot"]},"lotId":{"type":"string","minLength":1,"maxLength":256},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}},{"type":"object","additionalProperties":false,"required":["kind","entitlementId"],"properties":{"kind":{"type":"string","enum":["feature_entitlement"]},"entitlementId":{"type":"string","minLength":1,"maxLength":256}}}]}'));
var AppCommerceMoneySchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}}'));
var AppCommerceQuoteLineItemSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["amount","interval","kind","priceId","quantity","unitAmount","occurrence"],"properties":{"kind":{"type":"string","enum":["base","recurring_addon","one_time_addon"]},"priceId":{"type":"string"},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"quantity":{"type":"integer","minimum":1},"unitAmount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"amount":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}'));
var AppCommerceQuoteAddonTermSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["addonId","addonRevisionId","revision","price","interval","benefits","expiry","eligibility","standalone","occurrence"],"properties":{"addonId":{"type":"string"},"addonRevisionId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}'));
var AppCommerceAddonBenefitSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}'));
var AppCommerceAddonEligibilitySchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]}'));
var AppCommerceAddonExpirySchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}'));
var AppCommerceAddonCancellationSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["kind","effectiveAt","requestedAt"],"properties":{"kind":{"type":"string","enum":["scheduled","immediate"]},"effectiveAt":{"type":"string","format":"date-time"},"requestedAt":{"type":"string","format":"date-time"}}}'));
var AppActionAccessSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["role_only"]}}},{"type":"object","additionalProperties":false,"required":["kind","capabilities"],"properties":{"kind":{"type":"string","enum":["requires_capabilities"]},"capabilities":{"type":"array","minItems":1,"maxItems":128,"uniqueItems":true,"items":{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}}}}]}'));
var AppCustomerWorkspaceRoleAssignmentSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["membershipId","role","policyRevision","version"],"properties":{"membershipId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"role":{"type":"object","additionalProperties":false,"required":["source","key"],"properties":{"source":{"type":"string","enum":["app","workspace"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var AppCustomerWorkspaceInvitationContextSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspace","app","environment","connectionId"],"properties":{"workspace":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1,"maxLength":160}}},"app":{"type":"object","additionalProperties":false,"required":["id","name"],"properties":{"id":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"name":{"type":"string","minLength":1,"maxLength":160}}},"environment":{"type":"string","enum":["test","production"]},"connectionId":{"oneOf":[{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9._:-]+$"},{"type":"null"}]}}}'));
var WorkspaceLocalRoleDefinitionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["workspaceId","key","label","actionKeys","lifecycle","policyRevision","version"],"properties":{"workspaceId":{"type":"string","minLength":8,"maxLength":128,"pattern":"^[A-Za-z0-9_-]+$"},"key":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"},"label":{"type":"string","minLength":1,"maxLength":160},"actionKeys":{"type":"array","maxItems":256,"items":{"type":"string","minLength":1,"maxLength":64,"pattern":"^[a-z][a-z0-9_.:-]{0,63}$"}},"lifecycle":{"type":"string","enum":["published","deprecated"]},"policyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"version":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var AppCustomerWorkspaceSeatStateSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["counted","reserved","effectiveLimit","source","limits","grandfatheredOverLimit"],"properties":{"counted":{"type":"integer","minimum":0,"maximum":9007199254740991},"reserved":{"type":"integer","minimum":0,"maximum":9007199254740991},"effectiveLimit":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"source":{"type":"string","enum":["app_default","workspace_override","verified_commerce","app_hard_ceiling"]},"limits":{"type":"object","additionalProperties":false,"required":["appDefault","appHardCeiling","workspaceOperatingLimit","verifiedCommerceCapacity"],"properties":{"appDefault":{"type":"integer","minimum":1,"maximum":9007199254740991},"appHardCeiling":{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},"workspaceOperatingLimit":{"oneOf":[{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},{"type":"null"}]},"verifiedCommerceCapacity":{"oneOf":[{"oneOf":[{"type":"integer","minimum":1,"maximum":9007199254740991},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}}]},{"type":"null"}]}}},"grandfatheredOverLimit":{"type":"boolean"}}}'));
var WorkspaceAccessRevisionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["membership","role","entitlement","configuration"],"properties":{"membership":{"type":"integer","minimum":1,"maximum":9007199254740991},"role":{"type":"integer","minimum":1,"maximum":9007199254740991},"entitlement":{"type":"integer","minimum":1,"maximum":9007199254740991},"configuration":{"type":"integer","minimum":1,"maximum":9007199254740991}}}'));
var WorkspaceAccessEffectiveSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["value","source","sourceRevision","ceiling","expiresAt"],"properties":{"value":{"oneOf":[{"type":["boolean","number","string"]},{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":0,"maximum":9007199254740991}}}]}]},"source":{"type":"string","enum":["plan","subscription","complimentary","addon","app_default","workspace_override"]},"sourceRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"ceiling":{"type":["number","null"]},"expiresAt":{"type":["string","null"],"format":"date-time"}}}'));
var AppCommercePlanRevisionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","planId","revision","status","features","includedMeters","price","interval","trialDays","metadata","createdAt","publishedAt","occurrence"],"properties":{"features":{"type":"object","additionalProperties":{"type":["boolean","number","string"]}},"includedMeters":{"type":"object","additionalProperties":{"type":["integer","null"],"minimum":0}},"featureTypes":{"type":"object","additionalProperties":{"type":"string","enum":["boolean","number","string"]}},"meterAllowances":{"type":"object","additionalProperties":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":0,"maximum":9007199254740991}}}]}},"seatAllowance":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"settings":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["key","value"],"properties":{"key":{"type":"string","minLength":1,"maxLength":128},"value":{"type":["boolean","number","string"]},"ceiling":{"type":"number"}}}},"trialDays":{"type":"integer","minimum":0,"maximum":365},"id":{"type":"string"},"planId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["draft","published","retired"]},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"metadata":{"type":"object","additionalProperties":{"type":"string"}},"createdAt":{"type":"string","format":"date-time"},"publishedAt":{"type":["string","null"],"format":"date-time"},"validationPolicyRevision":{"type":"integer","minimum":1,"maximum":9007199254740991},"periodicAllowances":{"type":"array","maxItems":100,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["paid_subscription_period"]},"meterKey":{"type":"string","minLength":1,"maxLength":128},"unit":{"type":"string","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units","cadence"],"properties":{"kind":{"type":"string","enum":["complimentary_calendar_period"]},"meterKey":{"type":"string","minLength":1,"maxLength":128},"unit":{"type":"string","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991},"cadence":{"type":"string","enum":["month","year"]}}}]}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}'));
var AppCommerceAddonRecordSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","catalogId","key","name","description","price","interval","active","features","entitlementDuration","createdAt","occurrence"],"properties":{"id":{"type":"string"},"catalogId":{"type":"string"},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"name":{"type":"string","minLength":1,"maxLength":240},"description":{"type":"string","maxLength":2000},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"active":{"type":"boolean"},"features":{"type":"object","additionalProperties":{"type":["boolean","number","string"]}},"entitlementDuration":{"type":"string","enum":["period","indefinite"]},"createdAt":{"type":"string","format":"date-time"},"currentRevisionId":{"type":["string","null"]},"revisions":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["id","addonId","revision","status","price","interval","benefits","expiry","eligibility","standalone","createdAt","publishedAt","occurrence"],"properties":{"id":{"type":"string"},"addonId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["draft","published","retired"]},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"createdAt":{"type":"string","format":"date-time"},"publishedAt":{"type":["string","null"],"format":"date-time"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}'));
var AppCommerceAddonRevisionSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","addonId","revision","status","price","interval","benefits","expiry","eligibility","standalone","createdAt","publishedAt","occurrence"],"properties":{"id":{"type":"string"},"addonId":{"type":"string"},"revision":{"type":"integer","minimum":1,"maximum":9007199254740991},"status":{"type":"string","enum":["draft","published","retired"]},"price":{"type":"object","additionalProperties":false,"required":["amountMinor","currency"],"properties":{"amountMinor":{"type":"integer","minimum":0},"currency":{"type":"string"}}},"interval":{"type":["string","null"],"enum":["month","year","one_time",null]},"benefits":{"type":"array","minItems":1,"items":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","featureKey","value"],"properties":{"kind":{"type":"string","enum":["feature"]},"featureKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"value":{"type":["boolean","number","string"]}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["credits"]},"meterKey":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}},"expiry":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["none"]}}},{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["period"]}}},{"type":"object","additionalProperties":false,"required":["kind","days"],"properties":{"kind":{"type":"string","enum":["duration_days"]},"days":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]},"eligibility":{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["any_plan"]}}},{"type":"object","additionalProperties":false,"required":["kind","planRevisionIds"],"properties":{"kind":{"type":"string","enum":["specified_plans"]},"planRevisionIds":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string","minLength":1}}}}]},"standalone":{"type":"boolean"},"createdAt":{"type":"string","format":"date-time"},"publishedAt":{"type":["string","null"],"format":"date-time"},"occurrence":{"type":"integer","minimum":0,"maximum":2147483647}}}'));
var AppCommerceMeterSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["id","key","name","unit","aggregation","createdAt"],"properties":{"id":{"type":"string"},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"name":{"type":"string","minLength":1,"maxLength":240},"unit":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"},"aggregation":{"type":"string","enum":["sum","count","last"]},"createdAt":{"type":"string","format":"date-time"}}}'));
var AppCommerceFeatureValueSchema = readRuntimeSchema(JSON.parse('{"type":["boolean","number","string"]}'));
var AppActionCapabilitySchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["kind","key"],"properties":{"kind":{"type":"string","enum":["feature","meter","setting"]},"key":{"type":"string","minLength":1,"maxLength":128,"pattern":"^[a-z][a-z0-9_.:-]{0,127}$"}}}'));
var PlanMeterAllowanceSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":0,"maximum":9007199254740991}}}]}'));
var PlanFeatureValueKindSchema = readRuntimeSchema(JSON.parse('{"type":"string","enum":["boolean","number","string"]}'));
var PlanSeatAllowanceSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind"],"properties":{"kind":{"type":"string","enum":["unlimited"]}}},{"type":"object","additionalProperties":false,"required":["kind","units"],"properties":{"kind":{"type":"string","enum":["finite"]},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}}]}'));
var PlanSettingTermSchema = readRuntimeSchema(JSON.parse('{"type":"object","additionalProperties":false,"required":["key","value"],"properties":{"key":{"type":"string","minLength":1,"maxLength":128},"value":{"type":["boolean","number","string"]},"ceiling":{"type":"number"}}}'));
var PlanPeriodicAllowanceTermSchema = readRuntimeSchema(JSON.parse('{"oneOf":[{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units"],"properties":{"kind":{"type":"string","enum":["paid_subscription_period"]},"meterKey":{"type":"string","minLength":1,"maxLength":128},"unit":{"type":"string","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991}}},{"type":"object","additionalProperties":false,"required":["kind","meterKey","unit","units","cadence"],"properties":{"kind":{"type":"string","enum":["complimentary_calendar_period"]},"meterKey":{"type":"string","minLength":1,"maxLength":128},"unit":{"type":"string","minLength":1,"maxLength":128},"units":{"type":"integer","minimum":1,"maximum":9007199254740991},"cadence":{"type":"string","enum":["month","year"]}}}]}'));
function assertBillingOccurrence(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)
    throw new Error("billing_occurrence_invalid");
}
function normalizeBillingOccurrence(input) {
  if (input.occurrence !== undefined) {
    if (typeof input.occurrence !== "number")
      throw new Error("billing_occurrence_invalid");
    assertBillingOccurrence(input.occurrence);
    if (input.interval !== undefined && input.interval !== null) {
      if (normalizeBillingOccurrence({ interval: input.interval }) !== input.occurrence)
        throw new Error("billing_occurrence_interval_conflict");
    }
    return input.occurrence;
  }
  const value = input.interval === "one_time" ? 0 : input.interval === "month" ? 1 : input.interval === "year" ? 12 : null;
  if (value === null)
    throw new Error("billing_interval_invalid");
  assertBillingOccurrence(value);
  return value;
}
var evaluateAppCustomerWorkspaceAccessOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/access-evaluation",
  retrySafety: "safe",
  status: "stable"
};
var evaluateExternalAppCustomerWorkspaceAccessOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/access-evaluation",
  retrySafety: "safe",
  status: "stable"
};
var updateAppCommercePlanDraftOperation = {
  authorization: "session-or-app-credential",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/plans/{planId}",
  retrySafety: "unsafe",
  status: "stable"
};
var retireAppCommercePlanOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/plans/{planId}/retire",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCommerceViewOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce",
  retrySafety: "safe",
  status: "stable"
};
var createAppCommerceCatalogOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/catalog",
  retrySafety: "unsafe",
  status: "stable"
};
var simulateMockCommerceRenewalOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/simulate-renewal",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCommerceEnvironmentViewOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}",
  retrySafety: "safe",
  status: "stable"
};
var createAppCommerceFeatureOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/features",
  retrySafety: "unsafe",
  status: "stable"
};
var createAppCommerceAddonOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/addons",
  retrySafety: "unsafe",
  status: "stable"
};
var recordAppCommerceUsageOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/customers/{customerRef}/usage",
  retrySafety: "unsafe",
  status: "stable"
};
var requestAppCommerceRefundOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/invoices/{invoiceId}/refunds",
  retrySafety: "unsafe",
  status: "stable"
};
var publishAppCommercePlanOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/plans/{planId}/publish",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCommercePublisherAccountingOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/accounting",
  retrySafety: "safe",
  status: "stable"
};
var releaseAppCommercePublisherReservesOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/accounting/release-reserves",
  retrySafety: "unsafe",
  status: "stable"
};
var createAppCommerceSettlementOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/settlements",
  retrySafety: "unsafe",
  status: "stable"
};
var simulateAppCommercePayoutOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/settlements/{settlementId}/payouts",
  retrySafety: "unsafe",
  status: "stable"
};
var listAppCommercePlansOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/plans",
  retrySafety: "safe",
  status: "stable"
};
var createAppCommercePlanOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/plans",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCommerceEntitlementsOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/customers/{customerRef}/entitlements",
  retrySafety: "safe",
  status: "stable"
};
var listPersonalCommerceSubscriptionsOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/subscriptions",
  retrySafety: "safe",
  status: "stable"
};
var listPersonalCommerceCatalogOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/apps/{appId}/catalog",
  retrySafety: "safe",
  status: "stable"
};
var createPersonalCommerceQuoteOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/quotes",
  retrySafety: "unsafe",
  status: "stable"
};
var acceptPersonalCommerceQuoteOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/quotes/{quoteId}/accept",
  retrySafety: "unsafe",
  status: "stable"
};
var createPersonalCommerceCheckoutOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/checkouts",
  retrySafety: "unsafe",
  status: "stable"
};
var completePersonalCommerceCheckoutOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/checkouts/{checkoutRef}/complete",
  retrySafety: "unsafe",
  status: "stable"
};
var changePersonalCommerceSubscriptionOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/subscriptions/{subscriptionRef}/changes",
  retrySafety: "unsafe",
  status: "stable"
};
var cancelPersonalCommerceSubscriptionOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/subscriptions/{subscriptionRef}/cancel",
  retrySafety: "unsafe",
  status: "stable"
};
var resumePersonalCommerceSubscriptionOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/subscriptions/{subscriptionRef}/resume",
  retrySafety: "unsafe",
  status: "stable"
};
var listPersonalCommerceInvoicesOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/invoices",
  retrySafety: "safe",
  status: "stable"
};
var createPersonalCommercePortalSessionOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/portal-sessions",
  retrySafety: "unsafe",
  status: "stable"
};
var inspectCommercialBillingOperation = {
  authorization: "session",
  method: "GET",
  path: "/workspaces/{workspaceId}/billing",
  retrySafety: "safe",
  status: "stable"
};
var reviewCommercialBillingChangeOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/billing/change-reviews",
  retrySafety: "unsafe",
  status: "stable"
};
var authorizeCommercialBillingChangeOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/billing/change-authorizations",
  retrySafety: "unsafe",
  status: "stable"
};
var reviewCommercialBillingCancellationOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/billing/cancellation-reviews",
  retrySafety: "unsafe",
  status: "stable"
};
var confirmCommercialBillingCancellationOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/billing/cancellations",
  retrySafety: "unsafe",
  status: "stable"
};
var requestCommercialBillingRefundOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/billing/refund-requests",
  retrySafety: "unsafe",
  status: "stable"
};
var listWorkspacesOperation = {
  authorization: "session-or-management-oauth",
  method: "GET",
  path: "/workspaces",
  retrySafety: "safe",
  status: "stable"
};
var createWorkspaceOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces",
  retrySafety: "unsafe",
  status: "stable"
};
var getWorkspaceOperation = {
  authorization: "session-or-management-oauth",
  method: "GET",
  path: "/workspaces/{workspaceId}",
  retrySafety: "safe",
  status: "stable"
};
var getWorkspaceMerchantProfileOperation = {
  authorization: "session",
  method: "GET",
  path: "/workspaces/{workspaceId}/merchant",
  retrySafety: "safe",
  status: "stable"
};
var saveWorkspaceMerchantProfileOperation = {
  authorization: "session",
  method: "PUT",
  path: "/workspaces/{workspaceId}/merchant",
  retrySafety: "unsafe",
  status: "stable"
};
var listAuditEventsOperation = {
  authorization: "session",
  method: "GET",
  path: "/workspaces/{workspaceId}/audit-events",
  retrySafety: "safe",
  status: "stable"
};
var createAppOperation = {
  authorization: "session-or-workspace-service",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps",
  retrySafety: "unsafe",
  status: "stable"
};
var listAppsOperation = {
  authorization: "session-or-workspace-service",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps",
  retrySafety: "safe",
  status: "stable"
};
var getAppEnvironmentOperation = {
  authorization: "session-or-workspace-service",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}",
  retrySafety: "safe",
  status: "stable"
};
var changeAppEnvironmentStatusOperation = {
  authorization: "session-or-workspace-service",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}",
  retrySafety: "unsafe",
  status: "stable"
};
var listAppMembershipsOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships",
  retrySafety: "safe",
  status: "stable"
};
var inviteAppMembershipOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships",
  retrySafety: "safe",
  status: "stable"
};
var getAppMembershipOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}",
  retrySafety: "safe",
  status: "stable"
};
var changeAppMembershipStatusOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}/lifecycle",
  retrySafety: "safe",
  status: "stable"
};
var getAppMembershipAccessOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}/access",
  retrySafety: "safe",
  status: "stable"
};
var grantAppRoleOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}/roles",
  retrySafety: "safe",
  status: "stable"
};
var grantAppEntitlementOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}/entitlements",
  retrySafety: "safe",
  status: "stable"
};
var revokeAppEntitlementOperation = {
  authorization: "session-or-app-credential",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}/entitlements/{grantId}",
  retrySafety: "safe",
  status: "stable"
};
var revokeAppRoleOperation = {
  authorization: "session-or-app-credential",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/memberships/{membershipId}/roles/{grantId}",
  retrySafety: "safe",
  status: "stable"
};
var createBulkAccessPreviewOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/bulk-access/previews",
  retrySafety: "unsafe",
  status: "stable"
};
var getBulkAccessPreviewOperation = {
  authorization: "session",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/bulk-access/previews/{previewId}",
  retrySafety: "safe",
  status: "stable"
};
var executeBulkAccessPreviewOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/bulk-access/previews/{previewId}/executions",
  retrySafety: "safe",
  status: "stable"
};
var getBulkAccessOperationOperation = {
  authorization: "session",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/bulk-access/operations/{operationId}",
  retrySafety: "safe",
  status: "stable"
};
var cancelBulkAccessOperationOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/bulk-access/operations/{operationId}/cancellation",
  retrySafety: "safe",
  status: "stable"
};
var listBulkAccessResultsOperation = {
  authorization: "session",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/bulk-access/operations/{operationId}/results",
  retrySafety: "safe",
  status: "stable"
};
var inspectWorkspaceCapabilitiesOperation = {
  authorization: "workspace-service",
  method: "GET",
  path: "/workspaces/{workspaceId}/capabilities",
  retrySafety: "safe",
  status: "stable"
};
var replaceAppEnvironmentEndpointsOperation = {
  authorization: "session-or-workspace-service",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/endpoints",
  retrySafety: "unsafe",
  status: "stable"
};
var replaceAppEnvironmentOidcProfileOperation = {
  authorization: "session-or-workspace-service",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/oidc-profile",
  retrySafety: "unsafe",
  status: "stable"
};
var updateAppMetadataOperation = {
  authorization: "session-or-workspace-service",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}",
  retrySafety: "unsafe",
  status: "stable"
};
var issueWorkspaceAvatarIntentOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/avatar/intents",
  retrySafety: "unsafe",
  status: "stable"
};
var uploadWorkspaceAvatarOperation = {
  authorization: "session",
  method: "PUT",
  path: "/workspaces/{workspaceId}/avatar/intents/{intentId}",
  retrySafety: "unsafe",
  status: "stable"
};
var attachWorkspaceAvatarOperation = {
  authorization: "session",
  method: "PUT",
  path: "/workspaces/{workspaceId}/avatar",
  retrySafety: "unsafe",
  status: "stable"
};
var removeWorkspaceAvatarOperation = {
  authorization: "session",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/avatar",
  retrySafety: "unsafe",
  status: "stable"
};
var createAppIconUploadIntentOperation = {
  authorization: "session-or-workspace-service",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/icon/intents",
  retrySafety: "safe",
  status: "stable"
};
var uploadAppIconOperation = {
  authorization: "session-or-workspace-service",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/icon/intents/{intentId}",
  retrySafety: "unsafe",
  status: "stable"
};
var publishAppIconOperation = {
  authorization: "session-or-workspace-service",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/icon",
  retrySafety: "unsafe",
  status: "stable"
};
var clearAppIconOperation = {
  authorization: "session-or-workspace-service",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/icon",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppProfileMeOperation = {
  authorization: "public",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/me",
  retrySafety: "safe",
  status: "experimental"
};
var updateAppProfileMeOperation = {
  authorization: "public",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/me",
  retrySafety: "unsafe",
  status: "experimental"
};
var getAppProfileSubjectOperation = {
  authorization: "public",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}",
  retrySafety: "safe",
  status: "experimental"
};
var updateAppProfileSubjectOperation = {
  authorization: "public",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}",
  retrySafety: "unsafe",
  status: "experimental"
};
var createAppProfileUserAvatarIntentOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/user/avatar-intents",
  retrySafety: "unsafe",
  status: "experimental"
};
var createAppProfileSubjectUserAvatarIntentOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/user/avatar-intents",
  retrySafety: "unsafe",
  status: "experimental"
};
var createAppProfileAppAvatarIntentOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/app/avatar-intents",
  retrySafety: "unsafe",
  status: "experimental"
};
var createAppProfileSubjectAppAvatarIntentOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/app/avatar-intents",
  retrySafety: "unsafe",
  status: "experimental"
};
var uploadAppProfileUserAvatarOperation = {
  authorization: "public",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/user/avatar/{intentId}",
  retrySafety: "unsafe",
  status: "experimental"
};
var uploadAppProfileSubjectUserAvatarOperation = {
  authorization: "public",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/user/avatar/{intentId}",
  retrySafety: "unsafe",
  status: "experimental"
};
var uploadAppProfileAppAvatarOperation = {
  authorization: "public",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/app/avatar/{intentId}",
  retrySafety: "unsafe",
  status: "experimental"
};
var uploadAppProfileSubjectAppAvatarOperation = {
  authorization: "public",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/app/avatar/{intentId}",
  retrySafety: "unsafe",
  status: "experimental"
};
var publishAppProfileUserAvatarOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/user/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var removeAppProfileUserAvatarOperation = {
  authorization: "public",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/user/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var publishAppProfileSubjectUserAvatarOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/user/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var removeAppProfileSubjectUserAvatarOperation = {
  authorization: "public",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/user/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var publishAppProfileAppAvatarOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/app/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var removeAppProfileAppAvatarOperation = {
  authorization: "public",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profile/app/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var publishAppProfileSubjectAppAvatarOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/app/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var removeAppProfileSubjectAppAvatarOperation = {
  authorization: "public",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/profiles/{subjectId}/app/avatar",
  retrySafety: "unsafe",
  status: "experimental"
};
var listAppCustomerWorkspacesOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces",
  retrySafety: "safe",
  status: "stable"
};
var createAppCustomerWorkspaceOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCustomerWorkspaceOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}",
  retrySafety: "safe",
  status: "stable"
};
var renameAppCustomerWorkspaceOperation = {
  authorization: "session",
  method: "PATCH",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCustomerWorkspaceConfigurationOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/configuration",
  retrySafety: "safe",
  status: "stable"
};
var updateAppCustomerWorkspaceConfigurationOperation = {
  authorization: "session",
  method: "PATCH",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/configuration",
  retrySafety: "unsafe",
  status: "stable"
};
var listExternalAppCustomerWorkspacesOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces",
  retrySafety: "safe",
  status: "stable"
};
var createExternalAppCustomerWorkspaceOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces",
  retrySafety: "unsafe",
  status: "stable"
};
var getExternalAppCustomerWorkspaceOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}",
  retrySafety: "safe",
  status: "stable"
};
var renameExternalAppCustomerWorkspaceOperation = {
  authorization: "app-credential",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}",
  retrySafety: "unsafe",
  status: "stable"
};
var getExternalAppCustomerWorkspaceConfigurationOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/configuration",
  retrySafety: "safe",
  status: "stable"
};
var updateExternalAppCustomerWorkspaceConfigurationOperation = {
  authorization: "app-credential",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/configuration",
  retrySafety: "unsafe",
  status: "stable"
};
var getCustomerWorkspacePolicyOperation = {
  authorization: "session-or-workspace-service",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/customer-workspaces",
  retrySafety: "safe",
  status: "stable"
};
var updateCustomerWorkspacePolicyDraftOperation = {
  authorization: "session-or-workspace-service",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/customer-workspaces",
  retrySafety: "unsafe",
  status: "stable"
};
var publishCustomerWorkspacePolicyOperation = {
  authorization: "session-or-workspace-service",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/customer-workspaces/publish",
  retrySafety: "unsafe",
  status: "stable"
};
var listAppCustomerWorkspaceMembersOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/members",
  retrySafety: "safe",
  status: "stable"
};
var listExternalAppCustomerWorkspaceMembersOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/members",
  retrySafety: "safe",
  status: "stable"
};
var listAppCustomerWorkspaceInvitationsOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/invitations",
  retrySafety: "safe",
  status: "stable"
};
var createAppCustomerWorkspaceInvitationOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/invitations",
  retrySafety: "unsafe",
  status: "stable"
};
var listExternalAppCustomerWorkspaceInvitationsOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/invitations",
  retrySafety: "safe",
  status: "stable"
};
var createExternalAppCustomerWorkspaceInvitationOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/invitations",
  retrySafety: "unsafe",
  status: "stable"
};
var revokeAppCustomerWorkspaceInvitationOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/invitations/{invitationId}/revoke",
  retrySafety: "unsafe",
  status: "stable"
};
var revokeExternalAppCustomerWorkspaceInvitationOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/invitations/{invitationId}/revoke",
  retrySafety: "unsafe",
  status: "stable"
};
var resendAppCustomerWorkspaceInvitationOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/invitations/{invitationId}/resend",
  retrySafety: "unsafe",
  status: "stable"
};
var resendExternalAppCustomerWorkspaceInvitationOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/invitations/{invitationId}/resend",
  retrySafety: "unsafe",
  status: "stable"
};
var retryAppCustomerWorkspaceInvitationDeliveryOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/invitations/{invitationId}/retry-delivery",
  retrySafety: "unsafe",
  status: "stable"
};
var retryExternalAppCustomerWorkspaceInvitationDeliveryOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/invitations/{invitationId}/retry-delivery",
  retrySafety: "unsafe",
  status: "stable"
};
var listAppCustomerWorkspaceRolesOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/roles",
  retrySafety: "safe",
  status: "stable"
};
var createAppCustomerWorkspaceRoleOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/roles",
  retrySafety: "unsafe",
  status: "stable"
};
var listExternalAppCustomerWorkspaceRolesOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/roles",
  retrySafety: "safe",
  status: "stable"
};
var createExternalAppCustomerWorkspaceRoleOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/roles",
  retrySafety: "unsafe",
  status: "stable"
};
var replaceAppCustomerWorkspaceMemberRolesOperation = {
  authorization: "session",
  method: "PUT",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/roles",
  retrySafety: "unsafe",
  status: "stable"
};
var removeAppCustomerWorkspaceMemberRolesOperation = {
  authorization: "session",
  method: "DELETE",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/roles",
  retrySafety: "unsafe",
  status: "stable"
};
var replaceExternalAppCustomerWorkspaceMemberRolesOperation = {
  authorization: "app-credential",
  method: "PUT",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/roles",
  retrySafety: "unsafe",
  status: "stable"
};
var removeExternalAppCustomerWorkspaceMemberRolesOperation = {
  authorization: "app-credential",
  method: "DELETE",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/roles",
  retrySafety: "unsafe",
  status: "stable"
};
var suspendAppCustomerWorkspaceMemberOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/suspend",
  retrySafety: "unsafe",
  status: "stable"
};
var suspendExternalAppCustomerWorkspaceMemberOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/suspend",
  retrySafety: "unsafe",
  status: "stable"
};
var resumeAppCustomerWorkspaceMemberOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/resume",
  retrySafety: "unsafe",
  status: "stable"
};
var resumeExternalAppCustomerWorkspaceMemberOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/resume",
  retrySafety: "unsafe",
  status: "stable"
};
var removeAppCustomerWorkspaceMemberOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/remove",
  retrySafety: "unsafe",
  status: "stable"
};
var removeExternalAppCustomerWorkspaceMemberOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/members/{membershipId}/remove",
  retrySafety: "unsafe",
  status: "stable"
};
var leaveAppCustomerWorkspaceOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/leave",
  retrySafety: "unsafe",
  status: "stable"
};
var leaveExternalAppCustomerWorkspaceOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/leave",
  retrySafety: "unsafe",
  status: "stable"
};
var transferAppCustomerWorkspaceOwnershipOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/ownership-transfer",
  retrySafety: "unsafe",
  status: "stable"
};
var transferExternalAppCustomerWorkspaceOwnershipOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/ownership-transfer",
  retrySafety: "unsafe",
  status: "stable"
};
var getAppCustomerWorkspaceSeatsOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/seats",
  retrySafety: "safe",
  status: "stable"
};
var getExternalAppCustomerWorkspaceSeatsOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/seats",
  retrySafety: "safe",
  status: "stable"
};
var updateAppCustomerWorkspaceOperatingLimitOperation = {
  authorization: "session",
  method: "PATCH",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/seats/operating-limit",
  retrySafety: "unsafe",
  status: "stable"
};
var updateExternalAppCustomerWorkspaceOperatingLimitOperation = {
  authorization: "app-credential",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/seats/operating-limit",
  retrySafety: "unsafe",
  status: "stable"
};
var evaluateAppCustomerWorkspaceRolePermissionOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/role-permission-evaluation",
  retrySafety: "unsafe",
  status: "stable"
};
var evaluateExternalAppCustomerWorkspaceRolePermissionOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/role-permission-evaluation",
  retrySafety: "unsafe",
  status: "stable"
};
var previewAppCustomerWorkspaceInvitationOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/app-workspace-invitations/{invitationId}/preview",
  retrySafety: "safe",
  status: "stable"
};
var previewExternalAppCustomerWorkspaceInvitationOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspace-invitations/{invitationId}/preview",
  retrySafety: "safe",
  status: "stable"
};
var acceptAppCustomerWorkspaceInvitationOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/app-workspace-invitations/{invitationId}/accept",
  retrySafety: "unsafe",
  status: "stable"
};
var acceptExternalAppCustomerWorkspaceInvitationOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspace-invitations/{invitationId}/accept",
  retrySafety: "unsafe",
  status: "stable"
};
var declineAppCustomerWorkspaceInvitationOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/app-workspace-invitations/{invitationId}/decline",
  retrySafety: "unsafe",
  status: "stable"
};
var declineExternalAppCustomerWorkspaceInvitationOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspace-invitations/{invitationId}/decline",
  retrySafety: "unsafe",
  status: "stable"
};
var updateAppCustomerWorkspaceRoleOperation = {
  authorization: "session",
  method: "PATCH",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/roles/{roleKey}",
  retrySafety: "unsafe",
  status: "stable"
};
var updateExternalAppCustomerWorkspaceRoleOperation = {
  authorization: "app-credential",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/roles/{roleKey}",
  retrySafety: "unsafe",
  status: "stable"
};
var deprecateAppCustomerWorkspaceRoleOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/connections/{connectionId}/app-workspaces/{customerWorkspaceId}/roles/{roleKey}/deprecate",
  retrySafety: "unsafe",
  status: "stable"
};
var deprecateExternalAppCustomerWorkspaceRoleOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/roles/{roleKey}/deprecate",
  retrySafety: "unsafe",
  status: "stable"
};
var listPersonalCommerceContextChoicesOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/context",
  retrySafety: "safe",
  status: "stable"
};
var createAppCommerceAddonDraftOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/addons/drafts",
  retrySafety: "unsafe",
  status: "stable"
};
var updateAppCommerceAddonDraftOperation = {
  authorization: "session-or-app-credential",
  method: "PATCH",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/addons/{addonId}/draft",
  retrySafety: "unsafe",
  status: "stable"
};
var publishAppCommerceAddonRevisionOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/addons/{addonId}/publish",
  retrySafety: "unsafe",
  status: "stable"
};
var retireAppCommerceAddonRevisionOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/addons/{addonId}/retire",
  retrySafety: "unsafe",
  status: "stable"
};
var createAppCommerceMeterOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/meters",
  retrySafety: "unsafe",
  status: "stable"
};
var createPersonalCommerceAddonOrderOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/addon-orders",
  retrySafety: "unsafe",
  status: "stable"
};
var getPersonalCommerceAddonOrderOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/addon-orders/{orderId}",
  retrySafety: "safe",
  status: "stable"
};
var createPersonalCommerceAddonOrderCheckoutOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/addon-orders/{orderId}/checkout",
  retrySafety: "unsafe",
  status: "stable"
};
var completePersonalCommerceAddonOrderCheckoutOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/addon-orders/{orderId}/complete",
  retrySafety: "unsafe",
  status: "stable"
};
var listExternalAppCustomerWorkspaceCreditPoolsOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/credit-pools",
  retrySafety: "safe",
  status: "stable"
};
var getExternalAppCustomerWorkspaceCreditsOperation = {
  authorization: "app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/credits",
  retrySafety: "safe",
  status: "stable"
};
var consumeExternalAppCustomerWorkspaceCreditsOperation = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/app-workspaces/{customerWorkspaceId}/credit-consumptions",
  retrySafety: "unsafe",
  status: "stable"
};
var listPersonalCommerceCreditPoolsOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/credit-pools",
  retrySafety: "safe",
  status: "stable"
};
var getPersonalCommerceCreditsOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/credits",
  retrySafety: "safe",
  status: "stable"
};
var requestAppCommercePlanPurchaseRefundOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/plan-purchases/{purchaseId}/refunds",
  retrySafety: "unsafe",
  status: "stable"
};
var memberClientMethods = [
  "listMembers",
  "listInvitations",
  "invite",
  "revokeInvitation",
  "resendInvitation",
  "retryInvitationDelivery",
  "listRoleDefinitions",
  "assignRoles",
  "removeRoles",
  "suspendMember",
  "resumeMember",
  "removeMember",
  "leaveWorkspace",
  "transferOwnership",
  "getSeatState",
  "updateOperatingLimit",
  "evaluateRolePermission",
  "evaluateWorkspaceAccess",
  "getInvitation",
  "acceptInvitation",
  "declineInvitation",
  "createRoleDefinition",
  "updateRoleDefinition",
  "deprecateRoleDefinition"
];
function isCompleteMemberClient(value) {
  return memberClientMethods.every((method) => typeof value[method] === "function");
}
var operations = {
  getWorkspaceCredits: [
    getExternalAppCustomerWorkspaceCreditsOperation,
    getExternalAppCustomerWorkspaceCreditsOperation
  ],
  listWorkspaceCreditPools: [
    listExternalAppCustomerWorkspaceCreditPoolsOperation,
    listExternalAppCustomerWorkspaceCreditPoolsOperation
  ],
  consumeWorkspaceCredits: [
    consumeExternalAppCustomerWorkspaceCreditsOperation,
    consumeExternalAppCustomerWorkspaceCreditsOperation
  ],
  listMembers: [
    listAppCustomerWorkspaceMembersOperation,
    listExternalAppCustomerWorkspaceMembersOperation
  ],
  listInvitations: [
    listAppCustomerWorkspaceInvitationsOperation,
    listExternalAppCustomerWorkspaceInvitationsOperation
  ],
  invite: [
    createAppCustomerWorkspaceInvitationOperation,
    createExternalAppCustomerWorkspaceInvitationOperation
  ],
  revokeInvitation: [
    revokeAppCustomerWorkspaceInvitationOperation,
    revokeExternalAppCustomerWorkspaceInvitationOperation
  ],
  resendInvitation: [
    resendAppCustomerWorkspaceInvitationOperation,
    resendExternalAppCustomerWorkspaceInvitationOperation
  ],
  retryInvitationDelivery: [
    retryAppCustomerWorkspaceInvitationDeliveryOperation,
    retryExternalAppCustomerWorkspaceInvitationDeliveryOperation
  ],
  listRoleDefinitions: [
    listAppCustomerWorkspaceRolesOperation,
    listExternalAppCustomerWorkspaceRolesOperation
  ],
  assignRoles: [
    replaceAppCustomerWorkspaceMemberRolesOperation,
    replaceExternalAppCustomerWorkspaceMemberRolesOperation
  ],
  removeRoles: [
    removeAppCustomerWorkspaceMemberRolesOperation,
    removeExternalAppCustomerWorkspaceMemberRolesOperation
  ],
  suspendMember: [
    suspendAppCustomerWorkspaceMemberOperation,
    suspendExternalAppCustomerWorkspaceMemberOperation
  ],
  resumeMember: [
    resumeAppCustomerWorkspaceMemberOperation,
    resumeExternalAppCustomerWorkspaceMemberOperation
  ],
  removeMember: [
    removeAppCustomerWorkspaceMemberOperation,
    removeExternalAppCustomerWorkspaceMemberOperation
  ],
  leaveWorkspace: [
    leaveAppCustomerWorkspaceOperation,
    leaveExternalAppCustomerWorkspaceOperation
  ],
  transferOwnership: [
    transferAppCustomerWorkspaceOwnershipOperation,
    transferExternalAppCustomerWorkspaceOwnershipOperation
  ],
  getSeatState: [
    getAppCustomerWorkspaceSeatsOperation,
    getExternalAppCustomerWorkspaceSeatsOperation
  ],
  updateOperatingLimit: [
    updateAppCustomerWorkspaceOperatingLimitOperation,
    updateExternalAppCustomerWorkspaceOperatingLimitOperation
  ],
  evaluateRolePermission: [
    evaluateAppCustomerWorkspaceRolePermissionOperation,
    evaluateExternalAppCustomerWorkspaceRolePermissionOperation
  ],
  evaluateWorkspaceAccess: [
    evaluateAppCustomerWorkspaceAccessOperation,
    evaluateExternalAppCustomerWorkspaceAccessOperation
  ],
  getInvitation: [
    previewAppCustomerWorkspaceInvitationOperation,
    previewExternalAppCustomerWorkspaceInvitationOperation
  ],
  acceptInvitation: [
    acceptAppCustomerWorkspaceInvitationOperation,
    acceptExternalAppCustomerWorkspaceInvitationOperation
  ],
  declineInvitation: [
    declineAppCustomerWorkspaceInvitationOperation,
    declineExternalAppCustomerWorkspaceInvitationOperation
  ],
  createRoleDefinition: [
    createAppCustomerWorkspaceRoleOperation,
    createExternalAppCustomerWorkspaceRoleOperation
  ],
  updateRoleDefinition: [
    updateAppCustomerWorkspaceRoleOperation,
    updateExternalAppCustomerWorkspaceRoleOperation
  ],
  deprecateRoleDefinition: [
    deprecateAppCustomerWorkspaceRoleOperation,
    deprecateExternalAppCustomerWorkspaceRoleOperation
  ]
};
var operation = (name, external) => operations[name][external ? 1 : 0];
function operationNameFor(path, basePath, method) {
  const suffix = path.slice(basePath.length).split("?", 1)[0] ?? "";
  if (method === "GET" && suffix === "/credits")
    return "getWorkspaceCredits";
  if (method === "GET" && suffix === "/credit-pools")
    return "listWorkspaceCreditPools";
  if (method === "POST" && suffix === "/credit-consumptions")
    return "consumeWorkspaceCredits";
  if (method === "GET" && suffix === "/members")
    return "listMembers";
  if (method === "GET" && suffix === "/invitations")
    return "listInvitations";
  if (method === "POST" && suffix === "/invitations")
    return "invite";
  if (method === "GET" && suffix === "/roles")
    return "listRoleDefinitions";
  if (method === "POST" && suffix === "/roles")
    return "createRoleDefinition";
  if (method === "GET" && suffix === "/seats")
    return "getSeatState";
  if (method === "PATCH" && suffix === "/seats/operating-limit")
    return "updateOperatingLimit";
  if (method === "POST" && suffix === "/role-permission-evaluation")
    return "evaluateRolePermission";
  if (method === "POST" && suffix === "/access-evaluation")
    return "evaluateWorkspaceAccess";
  if (method === "POST" && suffix === "/leave")
    return "leaveWorkspace";
  if (method === "POST" && suffix === "/ownership-transfer")
    return "transferOwnership";
  if (method === "POST" && suffix.endsWith("/retry-delivery"))
    return "retryInvitationDelivery";
  if (method === "POST" && suffix.endsWith("/revoke"))
    return "revokeInvitation";
  if (method === "POST" && suffix.endsWith("/resend"))
    return "resendInvitation";
  if (method === "PUT" && suffix.endsWith("/roles"))
    return "assignRoles";
  if (method === "DELETE" && suffix.endsWith("/roles"))
    return "removeRoles";
  if (method === "POST" && suffix.endsWith("/suspend"))
    return "suspendMember";
  if (method === "POST" && suffix.endsWith("/resume"))
    return "resumeMember";
  if (method === "POST" && suffix.endsWith("/remove"))
    return "removeMember";
  if (method === "PATCH" && suffix.includes("/roles/"))
    return "updateRoleDefinition";
  if (method === "POST" && suffix.endsWith("/deprecate"))
    return "deprecateRoleDefinition";
  throw new Error(`Unknown app customer workspace member operation: ${method} ${suffix}`);
}
var id = (value, name) => {
  if (!/^[A-Za-z0-9_.:-]{8,128}$/u.test(value))
    throw new TypeError(`${name} is invalid.`);
};
var roleKey = (value) => {
  if (!/^[a-z][a-z0-9_.:-]{0,63}$/u.test(value))
    throw new TypeError("role key is invalid.");
};
var version = (value, name) => {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new TypeError(`${name} is invalid.`);
};
var key = (value) => {
  if (!/^[A-Za-z0-9._:-]{8,100}$/u.test(value))
    throw new TypeError("idempotencyKey is invalid.");
};
var session = (value) => {
  if (!/^[A-Za-z0-9_.-]{16,16384}$/u.test(value))
    throw new TypeError("sessionReference is invalid.");
};
var page = (input) => {
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100))
    throw new TypeError("limit is invalid.");
  if (input.cursor !== undefined && (!input.cursor || input.cursor.length > 4096))
    throw new TypeError("cursor is invalid.");
  return input.cursor || input.limit ? `?${new URLSearchParams({ ...input.cursor ? { cursor: input.cursor } : {}, ...input.limit ? { limit: String(input.limit) } : {} }).toString()}` : "";
};
var json = (value) => JSON.stringify(value);
var decode = (decoder, check) => async (response) => {
  const result = decoder(await response.json());
  if (!result.ok || check && !check(result.value))
    throw new TypeError("Invalid Authless app customer workspace member response.");
  return result.value;
};
var memberMatches = (workspaceId, value) => value.member.workspaceId === workspaceId;
var invitationMatches = (workspaceId, value) => value.invitation.workspaceId === workspaceId;
function createAppCustomerWorkspaceMembersClient(transport, external) {
  const base = (input) => ("connectionId" in input) ? `/me/connections/${encodeURIComponent(input.connectionId)}/app-workspaces/${encodeURIComponent(input.customerWorkspaceId)}` : `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/${encodeURIComponent(input.environment)}/app-workspaces/${encodeURIComponent(input.customerWorkspaceId)}`;
  const recipientBase = (input, action) => ("workspaceId" in input) ? `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/${encodeURIComponent(input.environment)}/app-workspace-invitations/${encodeURIComponent(input.invitationId)}/${action}` : `/me/app-workspace-invitations/${encodeURIComponent(input.invitationId)}/${action}`;
  const validatePath = (input) => {
    const isExternalPath = "sessionReference" in input;
    if (isExternalPath !== external)
      throw new TypeError("client path family does not match client mode.");
    id(input.customerWorkspaceId, "customerWorkspaceId");
    if ("connectionId" in input)
      id(input.connectionId, "connectionId");
    else {
      id(input.workspaceId, "workspaceId");
      id(input.appId, "appId");
      session(input.sessionReference);
    }
  };
  const headers = (input) => {
    if (input.sessionReference)
      session(input.sessionReference);
    if (input.expected !== undefined)
      version(input.expected, "expectedVersion");
    if (input.idempotencyKey)
      key(input.idempotencyKey);
    return {
      ...input.sessionReference ? { "x-session-reference": input.sessionReference } : {},
      ...input.expected === undefined ? {} : { "if-match": `"${input.expected}"` },
      ...input.idempotencyKey ? { "idempotency-key": input.idempotencyKey } : {}
    };
  };
  const run = (input, path, method, body, decodeResponse, extra = {}) => transport.execute({
    operation: operation(operationNameFor(path, base(input), method), external),
    path,
    correlationId: input.correlationId,
    ...body === undefined ? {} : { body: json(body) },
    headers: headers({
      sessionReference: "sessionReference" in input ? input.sessionReference : undefined,
      ...extra
    }),
    decode: decodeResponse
  });
  const client = {};
  client.getWorkspaceCredits = async (input) => {
    if (!external)
      throw new TypeError("Credit reads require app-session authority.");
    validatePath(input);
    const query = new URLSearchParams({
      customerId: input.customerId,
      meterKey: input.meterKey,
      unit: input.unit,
      ...input.cursor ? { cursor: input.cursor } : {},
      ...input.limit ? { pageSize: String(input.limit) } : {}
    });
    return run(input, `${base(input)}/credits?${query.toString()}`, "GET", undefined, decode(decodeWorkspaceCreditSnapshotResponse));
  };
  client.listWorkspaceCreditPools = async (input) => {
    if (!external)
      throw new TypeError("Credit pool reads require app-session authority.");
    validatePath(input);
    const query = new URLSearchParams({
      customerId: input.customerId,
      ...input.cursor ? { cursor: input.cursor } : {},
      ...input.limit ? { pageSize: String(input.limit) } : {}
    });
    return run(input, `${base(input)}/credit-pools?${query.toString()}`, "GET", undefined, decode(decodeWorkspaceCreditPoolListResponse));
  };
  client.consumeWorkspaceCredits = async (input) => {
    if (!external)
      throw new TypeError("Credit consumption requires app-session authority.");
    validatePath(input);
    return run(input, `${base(input)}/credit-consumptions`, "POST", {
      customerId: input.customerId,
      meterKey: input.meterKey,
      unit: input.unit,
      actionKey: input.actionKey,
      units: input.units
    }, decode(decodeWorkspaceCreditConsumptionResponse), { idempotencyKey: input.idempotencyKey });
  };
  client.listMembers = async (input) => {
    validatePath(input);
    page(input);
    return run(input, `${base(input)}/members${page(input)}`, "GET", undefined, decode(decodeAppCustomerWorkspaceMemberListResponse, (value) => value.members.every((member) => member.workspaceId === input.customerWorkspaceId)));
  };
  client.listInvitations = async (input) => {
    validatePath(input);
    page(input);
    return run(input, `${base(input)}/invitations${page(input)}`, "GET", undefined, decode(decodeAppCustomerWorkspaceInvitationListResponse, (value) => value.invitations.every((invitation) => invitation.workspaceId === input.customerWorkspaceId)));
  };
  client.invite = async (input) => {
    validatePath(input);
    version(input.expectedPolicyRevision, "expectedPolicyRevision");
    key(input.idempotencyKey);
    if (!input.recipientEmail || !Array.isArray(input.requestedRoles) || !input.expiresAt || input.locale !== undefined && input.locale !== "en" && input.locale !== "ar")
      throw new TypeError("invite input is invalid.");
    return run(input, `${base(input)}/invitations`, "POST", {
      recipientEmail: input.recipientEmail,
      requestedRoles: input.requestedRoles,
      expiresAt: input.expiresAt,
      expectedPolicyRevision: input.expectedPolicyRevision,
      locale: input.locale ?? "en"
    }, decode(decodeAppCustomerWorkspaceInvitationResponse, (value) => invitationMatches(input.customerWorkspaceId, value)), {
      idempotencyKey: input.idempotencyKey
    });
  };
  function invitationCommand(action) {
    return async (input) => {
      validatePath(input);
      id(input.invitationId, "invitationId");
      version(input.expectedInvitationVersion, "expectedInvitationVersion");
      key(input.idempotencyKey);
      const body = action === "retry-delivery" ? {
        expectedVersion: input.expectedInvitationVersion,
        ...input.deliveryAttempt === undefined ? {} : { deliveryAttempt: input.deliveryAttempt }
      } : { expectedVersion: input.expectedInvitationVersion };
      if (action === "retry-delivery")
        return run(input, `${base(input)}/invitations/${encodeURIComponent(input.invitationId)}/${action}`, "POST", body, decode(decodeDeliveryResult, (value) => value.invitationId === input.invitationId), {
          expected: input.expectedInvitationVersion,
          idempotencyKey: input.idempotencyKey
        });
      return run(input, `${base(input)}/invitations/${encodeURIComponent(input.invitationId)}/${action}`, "POST", body, decode(decodeAppCustomerWorkspaceInvitationResponse, (value) => invitationMatches(input.customerWorkspaceId, value)), {
        expected: input.expectedInvitationVersion,
        idempotencyKey: input.idempotencyKey
      });
    };
  }
  client.revokeInvitation = (input) => invitationCommand("revoke")(input);
  client.resendInvitation = (input) => invitationCommand("resend")(input);
  client.retryInvitationDelivery = (input) => invitationCommand("retry-delivery")(input);
  client.listRoleDefinitions = async (input) => {
    validatePath(input);
    return run(input, `${base(input)}/roles${page(input)}`, "GET", undefined, decode(decodeAppCustomerWorkspaceRoleCatalogueResponse, (value) => value.workspaceVersion >= 1));
  };
  const memberCommand = (action) => async (input) => {
    validatePath(input);
    id(input.membershipId, "membershipId");
    return run(input, `${base(input)}/members/${encodeURIComponent(input.membershipId)}/${action}`, "POST", {
      expectedVersion: input.expectedVersion,
      ...input.expectedPolicyRevision === undefined ? {} : { expectedPolicyRevision: input.expectedPolicyRevision }
    }, decode(decodeAppCustomerWorkspaceMemberResponse, (value) => memberMatches(input.customerWorkspaceId, value)), {
      expected: input.expectedVersion,
      idempotencyKey: input.idempotencyKey
    });
  };
  client.suspendMember = memberCommand("suspend");
  client.resumeMember = async (input) => {
    validatePath(input);
    id(input.membershipId, "membershipId");
    version(input.expectedPolicyRevision, "expectedPolicyRevision");
    return run(input, `${base(input)}/members/${encodeURIComponent(input.membershipId)}/resume`, "POST", {
      expectedVersion: input.expectedVersion,
      expectedPolicyRevision: input.expectedPolicyRevision
    }, decode(decodeAppCustomerWorkspaceMemberResponse, (value) => memberMatches(input.customerWorkspaceId, value)), {
      expected: input.expectedVersion,
      idempotencyKey: input.idempotencyKey
    });
  };
  client.removeMember = memberCommand("remove");
  client.assignRoles = async (input) => roleCommand(input, "PUT", "assignRoles");
  client.removeRoles = async (input) => roleCommand(input, "DELETE", "removeRoles");
  async function roleCommand(input, method, _name) {
    validatePath(input);
    id(input.membershipId, "membershipId");
    return run(input, `${base(input)}/members/${encodeURIComponent(input.membershipId)}/roles`, method, {
      roles: input.roles,
      expectedVersion: input.expectedVersion,
      expectedPolicyRevision: input.expectedPolicyRevision
    }, decode(decodeAppCustomerWorkspaceMemberResponse, (value) => memberMatches(input.customerWorkspaceId, value)), { expected: input.expectedVersion, idempotencyKey: input.idempotencyKey });
  }
  client.leaveWorkspace = async (input) => command(input, "/leave");
  client.transferOwnership = async (input) => {
    validatePath(input);
    id(input.targetMembershipId, "targetMembershipId");
    version(input.expectedTargetMembershipVersion, "expectedTargetMembershipVersion");
    return run(input, `${base(input)}/ownership-transfer`, "POST", {
      targetMembershipId: input.targetMembershipId,
      expectedVersion: input.expectedVersion,
      expectedTargetMembershipVersion: input.expectedTargetMembershipVersion
    }, decode(decodeAppCustomerWorkspaceMemberResponse, (value) => memberMatches(input.customerWorkspaceId, value)), { expected: input.expectedVersion, idempotencyKey: input.idempotencyKey });
  };
  async function command(input, suffix, body = {}) {
    validatePath(input);
    return run(input, `${base(input)}${suffix}`, "POST", {
      ...body,
      expectedVersion: input.expectedVersion,
      ...input.expectedPolicyRevision === undefined ? {} : { expectedPolicyRevision: input.expectedPolicyRevision }
    }, decode(decodeAppCustomerWorkspaceMemberResponse, (value) => memberMatches(input.customerWorkspaceId, value)), { expected: input.expectedVersion, idempotencyKey: input.idempotencyKey });
  }
  client.getSeatState = async (input) => {
    validatePath(input);
    return run(input, `${base(input)}/seats`, "GET", undefined, seatDecoder(input.customerWorkspaceId));
  };
  client.updateOperatingLimit = async (input) => {
    validatePath(input);
    if (input.limit !== null)
      version(input.limit, "limit");
    return run(input, `${base(input)}/seats/operating-limit`, "PATCH", {
      limit: input.limit,
      expectedVersion: input.expectedVersion,
      expectedPolicyRevision: input.expectedPolicyRevision
    }, seatDecoder(input.customerWorkspaceId), { expected: input.expectedVersion, idempotencyKey: input.idempotencyKey });
  };
  client.evaluateRolePermission = async (input) => {
    validatePath(input);
    roleKey(input.actionKey);
    return run(input, `${base(input)}/role-permission-evaluation`, "POST", { actionKey: input.actionKey }, decode(decodeCustomerWorkspaceRolePermissionDecision));
  };
  client.evaluateWorkspaceAccess = async (input) => {
    validatePath(input);
    const body = {
      actionKey: input.actionKey,
      ...input.featureKey === undefined ? {} : { featureKey: input.featureKey },
      ...input.meterKey === undefined ? {} : { meterKey: input.meterKey },
      ...input.requestedUnits === undefined ? {} : { requestedUnits: input.requestedUnits },
      ...input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }
    };
    if (input.requestedUnits !== undefined && (!Number.isSafeInteger(input.requestedUnits) || input.requestedUnits <= 0 || input.meterKey === undefined))
      throw new TypeError("requestedUnits is invalid.");
    const decoded = decodeWorkspaceAccessRequest(body);
    if (!decoded.ok)
      throw new TypeError("Invalid workspace access request.");
    return run(input, `${base(input)}/access-evaluation`, "POST", body, decode(decodeWorkspaceAccessDecision, (value) => value.workspaceId === input.customerWorkspaceId && value.actionKey === input.actionKey));
  };
  client.getInvitation = async (input) => recipient(input, "preview", false);
  client.acceptInvitation = async (input) => recipient(input, "accept", true);
  client.declineInvitation = async (input) => recipient(input, "decline", true);
  function recipient(input, action, mutation) {
    const isExternalPath = "sessionReference" in input;
    if (isExternalPath !== external)
      throw new TypeError("client path family does not match client mode.");
    if (isExternalPath) {
      id(input.workspaceId, "workspaceId");
      id(input.appId, "appId");
      session(input.sessionReference);
    }
    id(input.invitationId, "invitationId");
    if (!input.token || input.token.length < 16)
      throw new TypeError("token is invalid.");
    const expected = mutation ? input.expectedInvitationVersion : undefined;
    const idempotencyKey = mutation ? input.idempotencyKey : undefined;
    if (expected !== undefined)
      version(expected, "expectedInvitationVersion");
    if (idempotencyKey)
      key(idempotencyKey);
    const path = recipientBase(input, action);
    const name = action === "preview" ? "getInvitation" : action === "accept" ? "acceptInvitation" : "declineInvitation";
    const request = {
      operation: operation(name, external),
      path,
      correlationId: input.correlationId,
      body: json({
        token: input.token,
        ...expected === undefined ? {} : { expectedInvitationVersion: expected }
      }),
      headers: headers({
        sessionReference: "sessionReference" in input ? input.sessionReference : undefined,
        expected,
        idempotencyKey
      })
    };
    if (action === "preview")
      return transport.execute({
        ...request,
        decode: decode(decodeAppCustomerWorkspaceInvitationPreviewResponse, (value) => {
          const context = value.context;
          if (context.workspace.id !== value.invitation.workspaceId)
            return false;
          if (!isExternalPath)
            return true;
          return context.app.id === input.appId && context.environment === input.environment && context.connectionId === null;
        })
      });
    if (action === "accept")
      return transport.execute({
        ...request,
        decode: decode(decodeAppCustomerWorkspaceMemberResponse, undefined)
      });
    return transport.execute({
      ...request,
      decode: decode(decodeAppCustomerWorkspaceInvitationResponse, undefined)
    });
  }
  client.createRoleDefinition = async (input) => roleDefinition(input, "POST", "create");
  client.updateRoleDefinition = async (input) => roleDefinition(input, "PATCH", "update");
  client.deprecateRoleDefinition = async (input) => roleDefinition(input, "POST", "deprecate");
  async function roleDefinition(input, method, kind) {
    validatePath(input);
    const keyValue = input.roleKey ?? input.key;
    if (keyValue)
      roleKey(keyValue);
    if (!input.label.trim() || !Array.isArray(input.actionKeys))
      throw new TypeError("role definition is invalid.");
    const rolePath = kind === "create" ? "" : `/${encodeURIComponent(keyValue ?? "")}${kind === "deprecate" ? "/deprecate" : ""}`;
    const body = kind === "create" ? {
      key: keyValue ?? "",
      label: input.label,
      actionKeys: input.actionKeys,
      expectedVersion: input.expectedVersion,
      expectedPolicyRevision: input.expectedPolicyRevision
    } : {
      label: input.label,
      actionKeys: input.actionKeys,
      expectedVersion: input.expectedVersion,
      expectedWorkspaceVersion: input.expectedWorkspaceVersion ?? input.expectedVersion,
      expectedPolicyRevision: input.expectedPolicyRevision
    };
    return run(input, `${base(input)}/roles${rolePath}`, method, body, decode(decodeAppCustomerWorkspaceRoleResponse), { expected: input.expectedVersion, idempotencyKey: input.idempotencyKey });
  }
  if (!isCompleteMemberClient(client))
    throw new TypeError("Incomplete app customer workspace member client.");
  return client;
}
function seatDecoder(workspaceId) {
  return async (response) => {
    const value = await response.json();
    const decoded = decodeAppCustomerWorkspaceSeatResponse(value);
    if (!decoded.ok || workspaceId.length === 0)
      throw new TypeError("Invalid seat response.");
    return decoded.value;
  };
}
function assertIdentifier(value, name) {
  if (!/^[A-Za-z0-9_-]{8,128}$/u.test(value))
    throw new TypeError(`${name} is invalid.`);
}
function assertEnvironment(value) {
  if (value !== "test" && value !== "production")
    throw new TypeError("environment is invalid.");
}
function assertVersion(value, name) {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new TypeError(`${name} is invalid.`);
}
function assertSessionReference(value) {
  if (!/^[A-Za-z0-9_.-]{16,16384}$/u.test(value))
    throw new TypeError("sessionReference is invalid.");
}
function assertIdempotencyKey(value) {
  if (!/^[A-Za-z0-9._:-]{8,100}$/u.test(value))
    throw new TypeError("idempotencyKey is invalid.");
}
function query(cursor, limit, environmentId) {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100))
    throw new TypeError("limit is invalid.");
  const params = new URLSearchParams;
  if (cursor !== undefined) {
    if (!cursor || cursor.length > 4096)
      throw new TypeError("cursor is invalid.");
    params.set("cursor", cursor);
  }
  if (limit !== undefined)
    params.set("limit", String(limit));
  if (environmentId !== undefined) {
    assertIdentifier(environmentId, "environmentId");
    params.set("environmentId", environmentId);
  }
  return params.size ? `?${params.toString()}` : "";
}
function personalPath(input, suffix = "") {
  return `/me/connections/${encodeURIComponent(input.connectionId)}/app-workspaces${suffix}`;
}
function appPath(input, suffix = "") {
  return `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/${encodeURIComponent(input.environment)}/app-workspaces${suffix}`;
}
function ownerPath(input) {
  return `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/${encodeURIComponent(input.environment)}/customer-workspaces`;
}
function decode2(decoder) {
  return async (response) => {
    const result = decoder(await response.json());
    if (!result.ok)
      throw new TypeError("Invalid Authless app workspace response.");
    return result.value;
  };
}
function decodePage(response) {
  return decode2((value) => {
    const result = decodeAppCustomerWorkspaceListEnvelope(value);
    if (!result.ok || result.value.nextCursor === undefined || result.value.environments === undefined)
      return { ok: false, error: "invalid_request" };
    return {
      ok: true,
      value: {
        ...result.value,
        nextCursor: result.value.nextCursor,
        environments: result.value.environments
      }
    };
  })(response);
}
function headers(input) {
  if (input.sessionReference !== undefined)
    assertSessionReference(input.sessionReference);
  if (input.expectedVersion !== undefined)
    assertVersion(input.expectedVersion, "expectedVersion");
  if (input.expectedPolicyRevision !== undefined)
    assertVersion(input.expectedPolicyRevision, "expectedPolicyRevision");
  if (input.idempotencyKey !== undefined)
    assertIdempotencyKey(input.idempotencyKey);
  return {
    ...input.sessionReference === undefined ? {} : { "x-session-reference": input.sessionReference },
    ...input.expectedVersion === undefined ? {} : { "if-match": `"${input.expectedVersion}"` },
    ...input.expectedPolicyRevision === undefined ? {} : { "x-policy-revision": String(input.expectedPolicyRevision) },
    ...input.idempotencyKey === undefined ? {} : { "idempotency-key": input.idempotencyKey }
  };
}
function op(operation2, authorization) {
  return { ...operation2, authorization };
}
function name(value) {
  if (!value.trim() || value.trim().length > 160)
    throw new TypeError("displayName is invalid.");
}
function versionHeaders(input) {
  assertVersion(input.expectedVersion, "expectedVersion");
  assertIdempotencyKey(input.idempotencyKey);
  return {
    "if-match": `"${input.expectedVersion}"`,
    "idempotency-key": input.idempotencyKey
  };
}
function createAppCustomerWorkspacesClient(transport) {
  const personal = {};
  const appSession = {
    members: createAppCustomerWorkspaceMembersClient(transport, true),
    async list(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertEnvironment(input.environment);
      const result = await transport.execute({
        decode: decode2(decodeAppCustomerWorkspaceListEnvelope),
        correlationId: input.correlationId,
        headers: headers(input),
        operation: op(listExternalAppCustomerWorkspacesOperation, "app-credential"),
        path: `${appPath(input)}${query(input.cursor, input.limit)}`
      });
      return result.workspaces;
    },
    async listPage(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertEnvironment(input.environment);
      return transport.execute({
        decode: decodePage,
        correlationId: input.correlationId,
        headers: headers(input),
        operation: op(listExternalAppCustomerWorkspacesOperation, "app-credential"),
        path: `${appPath(input)}${query(input.cursor, input.limit)}`
      });
    },
    async create(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertEnvironment(input.environment);
      name(input.displayName);
      assertIdempotencyKey(input.idempotencyKey);
      if (input.expectedPolicyRevision !== undefined)
        assertVersion(input.expectedPolicyRevision, "expectedPolicyRevision");
      const body = {
        displayName: input.displayName.trim(),
        ...input.expectedPolicyRevision === undefined ? {} : { expectedPolicyRevision: input.expectedPolicyRevision }
      };
      return transport.execute({
        decode: decode2(decodeAppCustomerWorkspaceEnvelope),
        body: JSON.stringify(body),
        correlationId: input.correlationId,
        headers: headers({
          sessionReference: input.sessionReference,
          idempotencyKey: input.idempotencyKey
        }),
        operation: op(createExternalAppCustomerWorkspaceOperation, "app-credential"),
        path: appPath(input)
      });
    },
    async get(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
      assertEnvironment(input.environment);
      const result = await transport.execute({
        decode: decode2(decodeAppCustomerWorkspaceEnvelope),
        correlationId: input.correlationId,
        headers: headers(input),
        operation: op(getExternalAppCustomerWorkspaceOperation, "app-credential"),
        path: appPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}`)
      });
      return result.workspace;
    },
    async rename(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
      assertEnvironment(input.environment);
      name(input.displayName);
      return transport.execute({
        decode: decode2(decodeAppCustomerWorkspaceEnvelope),
        body: JSON.stringify({
          displayName: input.displayName.trim(),
          expectedVersion: input.expectedVersion
        }),
        correlationId: input.correlationId,
        headers: headers(input),
        operation: op(renameExternalAppCustomerWorkspaceOperation, "app-credential"),
        path: appPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}`)
      });
    },
    async getConfiguration(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
      assertEnvironment(input.environment);
      return transport.execute({
        decode: decode2(decodeAppCustomerWorkspaceConfigurationEnvelope),
        correlationId: input.correlationId,
        headers: headers(input),
        operation: op(getExternalAppCustomerWorkspaceConfigurationOperation, "app-credential"),
        path: appPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}/configuration`)
      });
    },
    async updateConfiguration(input) {
      assertIdentifier(input.workspaceId, "workspaceId");
      assertIdentifier(input.appId, "appId");
      assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
      assertEnvironment(input.environment);
      const body = {
        overrides: input.overrides,
        expectedVersion: input.expectedVersion,
        expectedPolicyRevision: input.expectedPolicyRevision
      };
      return transport.execute({
        decode: decode2(decodeAppCustomerWorkspaceConfigurationEnvelope),
        body: JSON.stringify(body),
        correlationId: input.correlationId,
        headers: {
          ...headers({ sessionReference: input.sessionReference }),
          ...versionHeaders(input)
        },
        operation: op(updateExternalAppCustomerWorkspaceConfigurationOperation, "app-credential"),
        path: appPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}/configuration`)
      });
    }
  };
  personal.list = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    const result = await transport.execute({
      decode: decode2(decodeAppCustomerWorkspaceListEnvelope),
      correlationId: input.correlationId,
      operation: op(listAppCustomerWorkspacesOperation, "session"),
      path: personalPath(input)
    });
    return result.workspaces;
  };
  personal.listPage = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    return transport.execute({
      decode: decodePage,
      correlationId: input.correlationId,
      operation: op(listAppCustomerWorkspacesOperation, "session"),
      path: `${personalPath(input)}${query(input.cursor, input.limit, input.environmentId)}`
    });
  };
  personal.create = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    assertIdentifier(input.environmentId, "environmentId");
    name(input.displayName);
    assertIdempotencyKey(input.idempotencyKey);
    if (input.expectedPolicyRevision !== undefined)
      assertVersion(input.expectedPolicyRevision, "expectedPolicyRevision");
    const body = {
      environmentId: input.environmentId,
      displayName: input.displayName.trim(),
      ...input.expectedPolicyRevision === undefined ? {} : { expectedPolicyRevision: input.expectedPolicyRevision }
    };
    return transport.execute({
      decode: decode2(decodeAppCustomerWorkspaceEnvelope),
      body: JSON.stringify(body),
      correlationId: input.correlationId,
      headers: {
        "idempotency-key": input.idempotencyKey,
        ...input.expectedPolicyRevision === undefined ? {} : { "if-match": `"${input.expectedPolicyRevision}"` }
      },
      operation: op(createAppCustomerWorkspaceOperation, "session"),
      path: personalPath(input)
    });
  };
  personal.get = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
    const result = await transport.execute({
      decode: decode2(decodeAppCustomerWorkspaceEnvelope),
      correlationId: input.correlationId,
      operation: op(getAppCustomerWorkspaceOperation, "session"),
      path: personalPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}`)
    });
    return result.workspace;
  };
  personal.rename = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
    name(input.displayName);
    return transport.execute({
      decode: decode2(decodeAppCustomerWorkspaceEnvelope),
      body: JSON.stringify({
        displayName: input.displayName.trim(),
        expectedVersion: input.expectedVersion
      }),
      correlationId: input.correlationId,
      headers: headers(input),
      operation: op(renameAppCustomerWorkspaceOperation, "session"),
      path: personalPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}`)
    });
  };
  personal.getConfiguration = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
    return transport.execute({
      decode: decode2(decodeAppCustomerWorkspaceConfigurationEnvelope),
      correlationId: input.correlationId,
      operation: op(getAppCustomerWorkspaceConfigurationOperation, "session"),
      path: personalPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}/configuration`)
    });
  };
  personal.updateConfiguration = async (input) => {
    assertIdentifier(input.connectionId, "connectionId");
    assertIdentifier(input.customerWorkspaceId, "customerWorkspaceId");
    const body = {
      overrides: input.overrides,
      expectedVersion: input.expectedVersion,
      expectedPolicyRevision: input.expectedPolicyRevision
    };
    return transport.execute({
      decode: decode2(decodeAppCustomerWorkspaceConfigurationEnvelope),
      body: JSON.stringify(body),
      correlationId: input.correlationId,
      headers: versionHeaders(input),
      operation: op(updateAppCustomerWorkspaceConfigurationOperation, "session"),
      path: personalPath(input, `/${encodeURIComponent(input.customerWorkspaceId)}/configuration`)
    });
  };
  personal.appSession = appSession;
  personal.members = createAppCustomerWorkspaceMembersClient(transport, false);
  appSession.members = createAppCustomerWorkspaceMembersClient(transport, true);
  personal.getPolicy = async (input) => {
    assertIdentifier(input.workspaceId, "workspaceId");
    assertIdentifier(input.appId, "appId");
    assertEnvironment(input.environment);
    return transport.execute({
      decode: decode2(decodeCustomerWorkspacePolicyEnvelope),
      correlationId: input.correlationId,
      operation: op(getCustomerWorkspacePolicyOperation, "session-or-workspace-service"),
      path: ownerPath(input)
    });
  };
  personal.updatePolicyDraft = async (input) => {
    const body = {
      policy: input.policy,
      expectedVersion: input.expectedVersion
    };
    return transport.execute({
      decode: decode2(decodeCustomerWorkspacePolicyEnvelope),
      body: JSON.stringify(body),
      correlationId: input.correlationId,
      headers: headers(input),
      operation: op(updateCustomerWorkspacePolicyDraftOperation, "session-or-workspace-service"),
      path: ownerPath(input)
    });
  };
  personal.publishPolicy = async (input) => {
    const body = {
      expectedVersion: input.expectedVersion
    };
    return transport.execute({
      decode: decode2(decodeCustomerWorkspacePolicyEnvelope),
      body: JSON.stringify(body),
      correlationId: input.correlationId,
      headers: headers(input),
      operation: op(publishCustomerWorkspacePolicyOperation, "session-or-workspace-service"),
      path: `${ownerPath(input)}/publish`
    });
  };
  return personal;
}
function avatarOperation(input, action) {
  const subject = input.subjectId !== undefined;
  if (action === "intent") {
    return {
      ...subject ? input.side === "user" ? createAppProfileSubjectUserAvatarIntentOperation : createAppProfileSubjectAppAvatarIntentOperation : input.side === "user" ? createAppProfileUserAvatarIntentOperation : createAppProfileAppAvatarIntentOperation,
      authorization: "app-credential"
    };
  }
  if (action === "upload") {
    return {
      ...subject ? input.side === "user" ? uploadAppProfileSubjectUserAvatarOperation : uploadAppProfileSubjectAppAvatarOperation : input.side === "user" ? uploadAppProfileUserAvatarOperation : uploadAppProfileAppAvatarOperation,
      authorization: "app-credential"
    };
  }
  if (action === "publish") {
    return {
      ...subject ? input.side === "user" ? publishAppProfileSubjectUserAvatarOperation : publishAppProfileSubjectAppAvatarOperation : input.side === "user" ? publishAppProfileUserAvatarOperation : publishAppProfileAppAvatarOperation,
      authorization: "app-credential"
    };
  }
  return {
    ...subject ? input.side === "user" ? removeAppProfileSubjectUserAvatarOperation : removeAppProfileSubjectAppAvatarOperation : input.side === "user" ? removeAppProfileUserAvatarOperation : removeAppProfileAppAvatarOperation,
    authorization: "app-credential"
  };
}
function profilePath(input, suffix) {
  return "/workspaces/" + encodeURIComponent(input.workspaceId) + "/apps/" + encodeURIComponent(input.appId) + "/" + encodeURIComponent(input.environment) + suffix;
}
function avatarPath(input, suffix) {
  const target = input.subjectId ? `/profiles/${encodeURIComponent(input.subjectId)}/${input.side}` : `/profile/${input.side}`;
  return profilePath(input, `${target}/avatar${suffix}`);
}
function profileHeaders(input) {
  return {
    ...input.expectedVersion === undefined ? {} : { "if-match": `"${input.expectedVersion}"` },
    ...input.idempotencyKey === undefined ? {} : { "idempotency-key": input.idempotencyKey },
    ...input.sessionReference === undefined ? {} : { "x-session-reference": input.sessionReference }
  };
}
function createAppProfilesClient(transport) {
  return {
    async getApp(input) {
      const path = profilePath(input, `/profiles/${encodeURIComponent(input.subjectId)}`);
      return transport.execute({
        correlationId: input.correlationId,
        operation: {
          ...getAppProfileSubjectOperation,
          authorization: "app-credential"
        },
        path
      });
    },
    async updateApp(input) {
      const path = profilePath(input, `/profiles/${encodeURIComponent(input.subjectId)}`);
      const body = {
        ...input.displayName !== undefined ? { displayName: input.displayName } : {},
        expectedVersion: input.expectedVersion
      };
      return transport.execute({
        body: JSON.stringify(body),
        correlationId: input.correlationId,
        headers: profileHeaders(input),
        operation: {
          ...updateAppProfileSubjectOperation,
          authorization: "app-credential"
        },
        path
      });
    },
    async getUser(input) {
      return transport.execute({
        correlationId: input.correlationId,
        headers: profileHeaders(input),
        operation: {
          ...getAppProfileMeOperation,
          authorization: "app-credential"
        },
        path: profilePath(input, "/profile/me")
      });
    },
    async updateUser(input) {
      if (input.displayName !== undefined && input.resetFields !== undefined)
        throw new TypeError("displayName and resetFields cannot be used together.");
      const body = input.resetFields === undefined ? {
        ...input.displayName !== undefined ? { displayName: input.displayName } : {},
        expectedVersion: input.expectedVersion
      } : {
        expectedVersion: input.expectedVersion,
        resetFields: [...input.resetFields]
      };
      return transport.execute({
        body: JSON.stringify(body),
        correlationId: input.correlationId,
        headers: profileHeaders(input),
        operation: {
          ...updateAppProfileMeOperation,
          authorization: "app-credential"
        },
        path: profilePath(input, "/profile/me")
      });
    },
    async resetUser(input) {
      return this.updateUser({
        ...input,
        resetFields: input.resetFields ?? ["avatar", "displayName"]
      });
    },
    async issueAvatarIntent(input) {
      return transport.execute({
        correlationId: input.correlationId,
        operation: avatarOperation(input, "intent"),
        path: avatarPath(input, "-intents")
      });
    },
    async uploadAvatar(input) {
      return transport.execute({
        body: input.body,
        correlationId: input.correlationId,
        headers: {
          ...profileHeaders(input),
          "content-type": input.contentType
        },
        operation: avatarOperation(input, "upload"),
        path: avatarPath(input, `/${encodeURIComponent(input.intentId)}`)
      });
    },
    async publishAvatar(input) {
      return transport.execute({
        body: JSON.stringify({
          assetId: input.assetId,
          revision: input.revision
        }),
        correlationId: input.correlationId,
        headers: profileHeaders(input),
        operation: avatarOperation(input, "publish"),
        path: avatarPath(input, "")
      });
    },
    async removeAvatar(input) {
      return transport.execute({
        body: JSON.stringify({ expectedVersion: input.expectedVersion }),
        correlationId: input.correlationId,
        headers: profileHeaders(input),
        operation: avatarOperation(input, "remove"),
        path: avatarPath(input, "")
      });
    }
  };
}
function createAppClient(transport) {
  return {
    async create(input) {
      const path = createAppOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const body = await transport.execute({
        body: JSON.stringify({
          description: input.description,
          name: input.name,
          ownerContactEmail: input.ownerContactEmail
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppOperation,
        path
      });
      return body.app;
    },
    async getEnvironment(input) {
      const path = getAppEnvironmentOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{environment}", encodeURIComponent(input.environment));
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getAppEnvironmentOperation,
        path
      });
      return body.environment;
    },
    async list(input) {
      const query2 = new URLSearchParams;
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      const suffix = query2.size === 0 ? "" : `?${query2}`;
      const path = listAppsOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      return transport.execute({
        correlationId: input.correlationId,
        operation: listAppsOperation,
        path: `${path}${suffix}`
      });
    },
    async updateMetadata(input) {
      const path = updateAppMetadataOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      const body = await transport.execute({
        body: JSON.stringify({
          description: input.description,
          expectedVersion: input.expectedVersion,
          name: input.name,
          ownerContactEmail: input.ownerContactEmail
        }),
        correlationId: input.correlationId,
        headers: { "if-match": `"${input.expectedVersion}"` },
        operation: updateAppMetadataOperation,
        path
      });
      return body.app;
    },
    async replaceEndpoints(input) {
      const path = replaceAppEnvironmentEndpointsOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{environment}", encodeURIComponent(input.environment));
      const body = await transport.execute({
        body: JSON.stringify({
          ...input.endpoints,
          confirmed: true,
          expectedVersion: input.expectedVersion
        }),
        correlationId: input.correlationId,
        headers: { "if-match": `"${input.expectedVersion}"` },
        operation: replaceAppEnvironmentEndpointsOperation,
        path
      });
      return body.environment;
    },
    async replaceOidcProfile(input) {
      const path = replaceAppEnvironmentOidcProfileOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{environment}", encodeURIComponent(input.environment));
      const body = await transport.execute({
        body: JSON.stringify({
          ...input.profile,
          confirmed: true,
          expectedVersion: input.expectedVersion
        }),
        correlationId: input.correlationId,
        headers: { "if-match": `"${input.expectedVersion}"` },
        operation: replaceAppEnvironmentOidcProfileOperation,
        path
      });
      return body.environment;
    },
    async activateEnvironment(input) {
      const path = changeAppEnvironmentStatusOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{environment}", "production");
      const body = await transport.execute({
        body: JSON.stringify({
          action: "activate",
          confirmed: true,
          expectedVersion: input.expectedVersion
        }),
        correlationId: input.correlationId,
        headers: { "if-match": `"${input.expectedVersion}"` },
        operation: changeAppEnvironmentStatusOperation,
        path
      });
      return body.environment;
    },
    async issueIconIntent(input) {
      const path = createAppIconUploadIntentOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      const body = await transport.execute({
        correlationId: input.correlationId ?? crypto.randomUUID(),
        operation: createAppIconUploadIntentOperation,
        path
      });
      return body.value;
    },
    async uploadIcon(input) {
      const path = uploadAppIconOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{intentId}", encodeURIComponent(input.intentId));
      const body = await transport.execute({
        body: input.body,
        correlationId: input.correlationId ?? crypto.randomUUID(),
        headers: { "content-type": input.contentType },
        operation: uploadAppIconOperation,
        path
      });
      return body.value;
    },
    async publishIcon(input) {
      const path = publishAppIconOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      const body = await transport.execute({
        body: JSON.stringify({
          assetId: input.assetId,
          expected: input.expected,
          revision: input.revision
        }),
        correlationId: input.correlationId ?? crypto.randomUUID(),
        operation: publishAppIconOperation,
        path
      });
      return body.value;
    },
    async clearIcon(input) {
      const path = clearAppIconOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      await transport.execute({
        body: JSON.stringify({ expected: input.expected }),
        correlationId: input.correlationId ?? crypto.randomUUID(),
        operation: clearAppIconOperation,
        path
      });
    }
  };
}
function createAuditClient(transport) {
  return {
    async list(input) {
      const query2 = new URLSearchParams;
      if (input.action !== undefined)
        query2.set("action", input.action);
      if (input.actorRef !== undefined)
        query2.set("actor", input.actorRef);
      if (input.appId !== undefined)
        query2.set("appId", input.appId);
      if (input.eventCorrelationId !== undefined)
        query2.set("correlation", input.eventCorrelationId);
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.from !== undefined)
        query2.set("from", input.from);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      if (input.outcome !== undefined)
        query2.set("outcome", input.outcome);
      if (input.resourceRef !== undefined)
        query2.set("resource", input.resourceRef);
      if (input.to !== undefined)
        query2.set("to", input.to);
      const suffix = query2.size === 0 ? "" : `?${query2}`;
      const path = listAuditEventsOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      return transport.execute({
        correlationId: input.correlationId,
        operation: listAuditEventsOperation,
        path: `${path}${suffix}`
      });
    }
  };
}
function workspacePath(operation2, workspaceId) {
  return operation2.path.replace("{workspaceId}", encodeURIComponent(workspaceId));
}
function createBillingClient(transport) {
  return {
    async inspect(input) {
      return transport.execute({
        correlationId: input.correlationId,
        operation: inspectCommercialBillingOperation,
        path: workspacePath(inspectCommercialBillingOperation, input.workspaceId)
      });
    },
    async reviewChange(input) {
      return transport.execute({
        body: JSON.stringify({
          idempotencyKey: input.idempotencyKey,
          period: input.period,
          planId: input.planId,
          quantity: input.quantity
        }),
        correlationId: input.correlationId,
        operation: reviewCommercialBillingChangeOperation,
        path: workspacePath(reviewCommercialBillingChangeOperation, input.workspaceId)
      });
    },
    async authorizeChange(input) {
      return transport.execute({
        body: JSON.stringify({
          changeId: input.changeId
        }),
        correlationId: input.correlationId,
        operation: authorizeCommercialBillingChangeOperation,
        path: workspacePath(authorizeCommercialBillingChangeOperation, input.workspaceId)
      });
    },
    async reviewCancellation(input) {
      return transport.execute({
        body: JSON.stringify({
          idempotencyKey: input.idempotencyKey,
          mode: input.mode
        }),
        correlationId: input.correlationId,
        operation: reviewCommercialBillingCancellationOperation,
        path: workspacePath(reviewCommercialBillingCancellationOperation, input.workspaceId)
      });
    },
    async confirmCancellation(input) {
      return transport.execute({
        body: JSON.stringify({
          confirmationToken: input.confirmationToken,
          idempotencyKey: input.idempotencyKey
        }),
        correlationId: input.correlationId,
        operation: confirmCommercialBillingCancellationOperation,
        path: workspacePath(confirmCommercialBillingCancellationOperation, input.workspaceId)
      });
    },
    async requestRefund(input) {
      return transport.execute({
        body: JSON.stringify({
          amountMicros: input.amountMicros,
          category: input.category,
          consumedOverageMicros: input.consumedOverageMicros,
          idempotencyKey: input.idempotencyKey,
          invoiceRef: input.invoiceRef,
          verifiedCorrection: input.verifiedCorrection
        }),
        correlationId: input.correlationId,
        operation: requestCommercialBillingRefundOperation,
        path: workspacePath(requestCommercialBillingRefundOperation, input.workspaceId)
      });
    }
  };
}
var knownErrorCodes = new Set([
  "action_not_permitted",
  "app_environment_not_found",
  "app_membership_not_found",
  "app_access_grant_not_found",
  "connection_not_found",
  "audit_resource_not_found",
  "body_too_large",
  "bulk_access_operation_not_found",
  "bulk_access_preview_not_found",
  "confirmation_required",
  "commercial_dunning_suspended",
  "production_app_allowance_exhausted",
  "customer_reference_conflict",
  "definition_unavailable",
  "forbidden",
  "insufficient_scope",
  "invalid_lifecycle_transition",
  "invalid_oidc_profile",
  "insufficient_permission",
  "idempotency_conflict",
  "idempotency_required",
  "idempotency_key_required",
  "invalid_app",
  "invalid_audit_filter",
  "invalid_page",
  "invalid_policy",
  "invalid_request",
  "invalid_cursor",
  "invalid_limit",
  "invalid_state",
  "invalid_transition",
  "membership_unavailable",
  "operation_busy",
  "operation_not_cancellable",
  "preview_expired",
  "provider_error",
  "provider_failure",
  "provider_unavailable",
  "rate_limited",
  "resource_not_found",
  "results_expired",
  "results_unavailable",
  "session_required",
  "temporary_unavailable",
  "temporarily_unavailable",
  "unauthorized",
  "version_required",
  "version_conflict",
  "version_or_idempotency_required",
  "version_precondition_required",
  "not_found",
  "policy_required",
  "policy_conflict",
  "policy_revision_required",
  "environment_unavailable",
  "total_limit",
  "owned_limit",
  "invalid_endpoints",
  "environment_retired",
  "workspace_not_found"
]);
var transientStatuses = new Set([408, 500, 502, 503, 504]);
var workspaceServiceScopes = new Set([
  "app:read",
  "app:create",
  "app:write",
  "app:activate",
  "policy:read",
  "policy:write",
  "policy:activate",
  "endpoint:write",
  "oidc-profile:write",
  "credential:write"
]);
function record(value) {
  return value !== null && typeof value === "object" ? value : null;
}
function safeErrorCode(value) {
  if (!value || value.length > 128 || !/^[a-z0-9][a-z0-9_.-]*$/u.test(value))
    return null;
  return value;
}
function appAccessActor(value) {
  const actor = record(value);
  if (!actor || actor.kind !== "person" && actor.kind !== "service" || typeof actor.reference !== "string")
    return null;
  return { kind: actor.kind, reference: actor.reference };
}
function appAccessGrant(value) {
  const grant = record(value);
  const definition = record(grant?.definition);
  const createdBy = appAccessActor(grant?.createdBy);
  const revokedBy = grant?.revokedBy === null ? null : appAccessActor(grant?.revokedBy);
  if (!grant || !createdBy || !definition || typeof definition.description !== "string" || typeof definition.key !== "string" || typeof grant.appId !== "string" || typeof grant.effectiveAt !== "string" || grant.expiresAt !== null && typeof grant.expiresAt !== "string" || typeof grant.id !== "string" || grant.kind !== "entitlement" && grant.kind !== "role" || typeof grant.membershipId !== "string" || grant.revokedAt !== null && typeof grant.revokedAt !== "string" || grant.revokedBy !== null && !revokedBy || typeof grant.source !== "string" || grant.state !== "active" && grant.state !== "expired" && grant.state !== "revoked" && grant.state !== "scheduled" || !Number.isSafeInteger(grant.version) || grant.version < 1 || typeof grant.workspaceId !== "string")
    return;
  return {
    appId: grant.appId,
    createdBy,
    definition: {
      description: definition.description,
      key: definition.key
    },
    effectiveAt: grant.effectiveAt,
    expiresAt: grant.expiresAt,
    id: grant.id,
    kind: grant.kind,
    membershipId: grant.membershipId,
    revokedAt: grant.revokedAt,
    revokedBy,
    source: grant.source,
    state: grant.state,
    version: grant.version,
    workspaceId: grant.workspaceId
  };
}

class AuthlessApiError extends Error {
  action;
  code;
  correlationId;
  currentGrant;
  error;
  field;
  kind;
  outcome;
  preserveEdits;
  retryAt;
  retrySafety;
  status;
  requiredScope;
  constructor(input) {
    super(`Authless API request failed with status ${input.status}.`);
    this.name = "AuthlessApiError";
    this.action = input.action;
    this.code = input.code;
    this.correlationId = input.correlationId;
    this.currentGrant = input.currentGrant;
    this.error = input.error ?? input.code;
    this.field = input.field;
    this.kind = input.kind;
    this.outcome = input.outcome;
    this.preserveEdits = input.preserveEdits;
    this.retryAt = input.retryAt;
    this.retrySafety = input.retrySafety;
    this.status = input.status;
    this.requiredScope = input.requiredScope;
  }
}
function validateBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("baseUrl must be an absolute origin URL.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !loopback)
    throw new TypeError("baseUrl must use HTTPS outside loopback hosts.");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/")
    throw new TypeError("baseUrl must be an origin without credentials, path, query, or fragment.");
  return url.toString().replace(/\/$/u, "");
}
function createAuthlessTransport(options) {
  const baseUrl = validateBaseUrl(options.baseUrl);
  const sessionToken = typeof options.sessionToken === "string" && options.sessionToken.length > 0 ? options.sessionToken : undefined;
  const appCredentialToken = typeof options.appCredentialToken === "string" && options.appCredentialToken.length > 0 ? options.appCredentialToken : undefined;
  const managementAccessToken = typeof options.managementAccessToken === "string" && options.managementAccessToken.length > 0 ? options.managementAccessToken : undefined;
  const workspaceServiceCredentialToken = typeof options.workspaceServiceCredentialToken === "string" && options.workspaceServiceCredentialToken.length > 0 ? options.workspaceServiceCredentialToken : undefined;
  const credentials = [
    sessionToken,
    appCredentialToken,
    managementAccessToken,
    workspaceServiceCredentialToken
  ].filter((value) => value !== undefined);
  if (credentials.length !== 1)
    throw new TypeError("Exactly one server-side session, app credential, or management access token is required.");
  for (const [name2, value] of [
    ["sessionToken", sessionToken],
    ["appCredentialToken", appCredentialToken],
    ["managementAccessToken", managementAccessToken],
    ["workspaceServiceCredentialToken", workspaceServiceCredentialToken]
  ])
    if (value && /[\r\n]/u.test(value))
      throw new TypeError(`${name2} must not contain CR or LF characters.`);
  const request = options.fetch ?? globalThis.fetch;
  const baseDelayMilliseconds = options.retry?.baseDelayMilliseconds ?? 100;
  const maxAttempts = options.retry?.maxAttempts ?? 2;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3)
    throw new RangeError("retry.maxAttempts must be an integer from 1 through 3");
  if (!Number.isSafeInteger(baseDelayMilliseconds) || baseDelayMilliseconds < 0 || baseDelayMilliseconds > 30000)
    throw new RangeError("retry.baseDelayMilliseconds must be an integer from 0 through 30000");
  const waitForRetry = async (attempt) => {
    await new Promise((resolve) => setTimeout(resolve, baseDelayMilliseconds * 2 ** (attempt - 1)));
  };
  return {
    async execute(input) {
      const requestCorrelationId = normalizeCorrelationId(input.correlationId);
      const bearerAuthorization = input.operation.authorization === "guest" ? undefined : input.operation.authorization === "app-credential" ? appCredentialToken : input.operation.authorization === "session-or-app-credential" ? appCredentialToken || managementAccessToken : input.operation.authorization === "session-or-workspace-service" ? workspaceServiceCredentialToken || managementAccessToken : input.operation.authorization === "workspace-service" ? workspaceServiceCredentialToken : undefined;
      const guestAuthorization = input.operation.authorization === "guest";
      if ((appCredentialToken || workspaceServiceCredentialToken) && !bearerAuthorization && !guestAuthorization)
        throw new TypeError(input.operation.authorization === "session" || input.operation.authorization === "session-or-management-oauth" ? "This Authless API operation requires a platform session." : "This Authless API operation does not accept the configured credential.");
      if (input.headers && Object.keys(input.headers).some((name2) => /^(authorization|cookie|proxy-authorization|x-authless-client)$/iu.test(name2)) && !guestAuthorization)
        throw new TypeError("Request headers cannot override server credentials or client identity.");
      const authorityHeaders = guestAuthorization ? {} : appCredentialToken || managementAccessToken || workspaceServiceCredentialToken ? {
        authorization: `Bearer ${appCredentialToken ?? managementAccessToken ?? workspaceServiceCredentialToken}`
      } : { cookie: `__Host-authless_session=${sessionToken}` };
      let attempt = 1;
      let response;
      while (true) {
        try {
          response = await request(`${baseUrl}${input.path}`, {
            body: input.body,
            headers: {
              accept: "application/json",
              ...authorityHeaders,
              ...input.body === undefined ? {} : { "content-type": "application/json" },
              ...input.headers,
              "x-authless-client": "server",
              "x-correlation-id": requestCorrelationId
            },
            method: input.operation.method,
            redirect: "error"
          });
        } catch {
          if (input.operation.retrySafety !== "safe" || attempt >= maxAttempts)
            throw new AuthlessApiError({
              action: "inspect-status",
              code: "request_failed",
              correlationId: requestCorrelationId,
              kind: "network",
              outcome: "unknown",
              retrySafety: input.operation.retrySafety,
              status: 0
            });
          await waitForRetry(attempt);
          attempt += 1;
          continue;
        }
        const retryable = input.operation.retrySafety === "safe" && transientStatuses.has(response.status) && attempt < maxAttempts;
        if (!retryable)
          break;
        await response.arrayBuffer().catch(() => {
          return;
        });
        await waitForRetry(attempt);
        attempt += 1;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const responseCode = readApiErrorCode(body);
        const safeResponseCode = safeErrorCode(responseCode);
        const code = safeResponseCode && knownErrorCodes.has(safeResponseCode) ? safeResponseCode : "request_failed";
        const classification = classifyApiFailure({
          code: safeResponseCode,
          retryAfter: response.headers.get("retry-after"),
          status: response.status
        });
        const returnedCorrelationId = response.headers.get("x-correlation-id");
        const correlationId = returnedCorrelationId && isValidCorrelationId(returnedCorrelationId) ? returnedCorrelationId : requestCorrelationId;
        throw new AuthlessApiError({
          action: classification.action,
          code,
          correlationId,
          currentGrant: code === "version_conflict" ? appAccessGrant(body?.grant) : undefined,
          error: safeResponseCode ?? "request_failed",
          field: code === "invalid_policy" ? parsePolicyValidationField(body?.field) : undefined,
          kind: classification.kind,
          outcome: classification.outcome,
          preserveEdits: classification.preserveEdits,
          retryAt: classification.retryAt,
          retrySafety: input.operation.retrySafety,
          status: response.status,
          ...code === "insufficient_scope" && typeof body?.requiredScope === "string" && workspaceServiceScopes.has(body.requiredScope) ? { requiredScope: body.requiredScope } : {}
        });
      }
      return input.decode ? input.decode(response) : await response.json();
    }
  };
}
var operationPath = (template, input) => template.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{operationId}", encodeURIComponent(input.operationId));
function createBulkAccessClient(transport) {
  return {
    async cancelOperation(input) {
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          expectedVersion: input.expectedVersion
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedVersion}"`
        },
        operation: cancelBulkAccessOperationOperation,
        path: operationPath(cancelBulkAccessOperationOperation.path, input)
      });
    },
    async createPreview(input) {
      const path = createBulkAccessPreviewOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      const body = await transport.execute({
        body: JSON.stringify({
          action: input.action,
          ...input.entitlement ? { entitlement: input.entitlement } : {},
          filter: input.filter,
          reason: input.reason,
          ...input.role ? { role: input.role } : {}
        }),
        correlationId: input.correlationId,
        operation: createBulkAccessPreviewOperation,
        path
      });
      return body.preview;
    },
    async downloadResults(input) {
      const path = operationPath(listBulkAccessResultsOperation.path, input);
      return transport.execute({
        correlationId: input.correlationId,
        async decode(response) {
          const contentSha256 = response.headers.get("x-content-sha256");
          const rowCountHeader = response.headers.get("x-result-count");
          const rowCount = Number(rowCountHeader);
          if (!contentSha256 || !/^[a-f0-9]{64}$/.test(contentSha256) || rowCountHeader === null || !Number.isSafeInteger(rowCount) || rowCount < 0 || rowCount > 100)
            throw new AuthlessApiError({
              action: "contact-support",
              code: "invalid_response",
              correlationId: input.correlationId,
              kind: "provider",
              outcome: "unknown",
              retrySafety: listBulkAccessResultsOperation.retrySafety,
              status: response.status
            });
          return { content: await response.text(), contentSha256, rowCount };
        },
        headers: { accept: "application/x-ndjson" },
        operation: listBulkAccessResultsOperation,
        path: `${path}?download=1`
      });
    },
    async executePreview(input) {
      const path = executeBulkAccessPreviewOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{previewId}", encodeURIComponent(input.previewId));
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          previewIntegrityDigest: input.previewIntegrityDigest,
          previewVersion: input.previewVersion
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: executeBulkAccessPreviewOperation,
        path
      });
    },
    async getPreview(input) {
      const path = getBulkAccessPreviewOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{previewId}", encodeURIComponent(input.previewId));
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getBulkAccessPreviewOperation,
        path
      });
      return body.preview;
    },
    async getOperation(input) {
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getBulkAccessOperationOperation,
        path: operationPath(getBulkAccessOperationOperation.path, input)
      });
      return body.operation;
    },
    async listResults(input) {
      const query2 = new URLSearchParams;
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      const suffix = query2.size === 0 ? "" : `?${query2}`;
      return transport.execute({
        correlationId: input.correlationId,
        operation: listBulkAccessResultsOperation,
        path: `${operationPath(listBulkAccessResultsOperation.path, input)}${suffix}`
      });
    }
  };
}
function assertTreasurySimulationEnvironment(environment) {
  if (environment !== "test") {
    throw new Error("treasury_simulation_requires_test_environment");
  }
}
var listPersonalAddonOrdersOperation = {
  authorization: "session",
  method: "GET",
  path: "/me/commerce/addon-orders",
  retrySafety: "safe"
};
var cancelPersonalAddonOrderOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/addon-orders/{orderId}/cancel",
  retrySafety: "unsafe"
};
var requestAppCommerceAddonRefundOperation = {
  authorization: "session",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/addon-orders/{orderId}/refunds",
  retrySafety: "unsafe"
};
var requestPersonalRefundOperation = {
  authorization: "session",
  method: "POST",
  path: "/me/commerce/invoices/{invoiceId}/refund-requests",
  retrySafety: "unsafe"
};
var listAppCommerceReversalReconciliationsOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/reversal-reconciliations",
  retrySafety: "safe"
};
var getAppCommerceReversalCandidatesOperation = {
  authorization: "session-or-app-credential",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/reversal-reconciliations/{decisionKey}",
  retrySafety: "safe"
};
var resolveAppCommerceReversalReconciliationOperation = {
  authorization: "session-or-app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/commerce/{environment}/reversal-reconciliations/{decisionKey}/resolve",
  retrySafety: "unsafe"
};
function normalizeBillingOccurrence2(input) {
  return Number(normalizeBillingOccurrence(input));
}
function billingCadence(input) {
  const occurrence = normalizeBillingOccurrence2(input);
  return {
    occurrence: Number(occurrence),
    ...input.interval === undefined ? {} : { interval: input.interval }
  };
}
function normalizeResponseOccurrence(record2) {
  return {
    ...record2,
    occurrence: Number(normalizeBillingOccurrence2(record2))
  };
}
function replacePath(path, values) {
  return Object.entries(values).reduce((result, [key2, value]) => result.replace(`{${key2}}`, encodeURIComponent(value)), path);
}
function pageQuery(input, subscriptionId) {
  if (input.purpose === "retained_billing") {
    if (input.appId === undefined || input.environment === undefined)
      throw new TypeError("Retained commerce reads require appId and environment.");
    if (input.payerCustomerId === undefined)
      throw new TypeError("Retained commerce reads require payerCustomerId.");
  }
  const query2 = new URLSearchParams;
  if (input.appId !== undefined)
    query2.set("appId", input.appId);
  if (input.environment !== undefined)
    query2.set("environment", input.environment);
  if (input.cursor !== undefined)
    query2.set("cursor", input.cursor);
  if (input.limit !== undefined)
    query2.set("limit", String(input.limit));
  if (input.customerWorkspaceId !== undefined)
    query2.set("customerWorkspaceId", input.customerWorkspaceId);
  if (input.payerKind !== undefined)
    query2.set("payerKind", input.payerKind);
  if (input.payerCustomerId !== undefined)
    query2.set("payerCustomerId", input.payerCustomerId);
  if (input.purpose !== undefined)
    query2.set("purpose", input.purpose);
  if (subscriptionId !== undefined)
    query2.set("subscriptionId", subscriptionId);
  return query2.size === 0 ? "" : `?${query2.toString()}`;
}
function contextChoiceQuery(input) {
  const query2 = new URLSearchParams;
  if (input.appId !== undefined)
    query2.set("appId", input.appId);
  if (input.environment !== undefined)
    query2.set("environment", input.environment);
  if (input.cursor !== undefined)
    query2.set("cursor", input.cursor);
  if (input.limit !== undefined)
    query2.set("limit", String(input.limit));
  if (input.purpose !== undefined)
    query2.set("purpose", input.purpose);
  return query2.size === 0 ? "" : `?${query2.toString()}`;
}
function contextBody(selection) {
  if (selection === undefined)
    return {};
  const decoded = decodeAppCommerceContextSelection(selection);
  if (!decoded.ok)
    throw new TypeError("Invalid Authless commerce context selection.");
  return { commerceContext: decoded.value };
}
function createCommerceClient(transport) {
  return {
    async createCatalog(input) {
      const path = replacePath(createAppCommerceCatalogOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        body: JSON.stringify({
          defaultCurrency: input.defaultCurrency,
          name: input.name
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommerceCatalogOperation,
        path
      });
    },
    async getAppView(input) {
      const path = replacePath(getAppCommerceViewOperation.path, input);
      return transport.execute({
        correlationId: input.correlationId,
        operation: getAppCommerceViewOperation,
        path
      });
    },
    async getAppEnvironmentView(input) {
      const path = replacePath(getAppCommerceEnvironmentViewOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: getAppCommerceEnvironmentViewOperation,
        path
      });
    },
    async simulateMockRenewal(input) {
      const path = replacePath(simulateMockCommerceRenewalOperation.path, input);
      return transport.execute({
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: simulateMockCommerceRenewalOperation,
        path
      });
    },
    async listPlans(input) {
      const path = replacePath(listAppCommercePlansOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: listAppCommercePlansOperation,
        path
      });
    },
    async createPlan(input) {
      const path = replacePath(createAppCommercePlanOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      const body = await transport.execute({
        body: JSON.stringify({
          addOns: input.addOns,
          amountMicros: input.amountMicros,
          currency: input.currency,
          description: input.description,
          features: input.features,
          featureTypes: input.featureTypes,
          includedMeters: input.includedMeters,
          ...billingCadence(input),
          key: input.key,
          meterAllowances: input.meterAllowances,
          name: input.name,
          periodicAllowances: input.periodicAllowances,
          seatAllowance: input.seatAllowance,
          settings: input.settings,
          trialDays: input.trialDays
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommercePlanOperation,
        path
      });
      return normalizeResponseOccurrence(body.data);
    },
    async updatePlan(input) {
      const path = `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/commerce/${encodeURIComponent(input.environment)}/plans/${encodeURIComponent(input.planId)}`;
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommercePlanRevisionEnvelope(await response.json());
          if (!decoded.ok || decoded.value.data.planId !== input.planId)
            throw new TypeError("Invalid Authless plan revision response.");
          return {
            ...decoded.value,
            data: normalizeResponseOccurrence(decoded.value.data)
          };
        },
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        body: JSON.stringify({
          ...input.body,
          expectedRevision: input.expectedRevision
        }),
        operation: updateAppCommercePlanDraftOperation,
        path
      });
    },
    async retirePlan(input) {
      const path = `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/commerce/${encodeURIComponent(input.environment)}/plans/${encodeURIComponent(input.planId)}/retire`;
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommercePlanRevisionEnvelope(await response.json());
          if (!decoded.ok || decoded.value.data.planId !== input.planId)
            throw new TypeError("Invalid Authless plan revision response.");
          return {
            ...decoded.value,
            data: normalizeResponseOccurrence(decoded.value.data)
          };
        },
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        body: JSON.stringify({ expectedRevision: input.expectedRevision }),
        operation: retireAppCommercePlanOperation,
        path
      });
    },
    async createFeature(input) {
      const path = replacePath(createAppCommerceFeatureOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        body: JSON.stringify({
          description: input.description,
          key: input.key,
          metered: input.metered,
          name: input.name,
          ...input.valueKind === undefined ? {} : { valueKind: input.valueKind }
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommerceFeatureOperation,
        path
      });
    },
    async createAddon(input) {
      const path = replacePath(createAppCommerceAddonOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        body: JSON.stringify({
          amountMicros: input.amountMicros,
          currency: input.currency,
          description: input.description,
          entitlementDuration: input.entitlementDuration,
          features: input.features,
          ...billingCadence(input),
          key: input.key,
          name: input.name
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommerceAddonOperation,
        path
      });
    },
    async createAddonDraft(input) {
      const path = replacePath(createAppCommerceAddonDraftOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommerceAddonRecordEnvelope(await response.json());
          if (!decoded.ok || decoded.value.data.id.length === 0)
            throw new TypeError("Invalid Authless addon draft response.");
          return {
            ...decoded.value,
            data: normalizeResponseOccurrence(decoded.value.data)
          };
        },
        body: JSON.stringify({
          amountMicros: input.amountMicros,
          benefits: input.benefits,
          currency: input.currency,
          description: input.description,
          eligibility: input.eligibility,
          expiry: input.expiry,
          ...billingCadence(input),
          key: input.key,
          name: input.name,
          standalone: input.standalone
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommerceAddonDraftOperation,
        path
      });
    },
    async updateAddonDraft(input) {
      const path = replacePath(updateAppCommerceAddonDraftOperation.path, {
        addonId: input.addonId,
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommerceAddonRevisionEnvelope(await response.json());
          if (!decoded.ok)
            throw new TypeError("Invalid Authless addon revision response.");
          const revision = decoded.value.data;
          if (revision.addonId !== input.addonId || !Number.isSafeInteger(revision.revision) || revision.revision < 1)
            throw new TypeError("Invalid Authless addon revision response.");
          return decoded.value;
        },
        body: JSON.stringify({
          ...input.body,
          expectedRevision: input.expectedRevision
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: updateAppCommerceAddonDraftOperation,
        path
      });
    },
    async publishAddonRevision(input) {
      const path = replacePath(publishAppCommerceAddonRevisionOperation.path, {
        addonId: input.addonId,
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommerceAddonRevisionEnvelope(await response.json());
          if (!decoded.ok)
            throw new TypeError("Invalid Authless addon revision response.");
          const revision = decoded.value.data;
          if (revision.addonId !== input.addonId || !Number.isSafeInteger(revision.revision) || revision.revision < 1)
            throw new TypeError("Invalid Authless addon revision response.");
          return decoded.value;
        },
        body: JSON.stringify({ expectedRevision: input.expectedRevision }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: publishAppCommerceAddonRevisionOperation,
        path
      });
    },
    async retireAddonRevision(input) {
      const path = replacePath(retireAppCommerceAddonRevisionOperation.path, {
        addonId: input.addonId,
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommerceAddonRevisionEnvelope(await response.json());
          if (!decoded.ok)
            throw new TypeError("Invalid Authless addon revision response.");
          const revision = decoded.value.data;
          if (revision.addonId !== input.addonId || !Number.isSafeInteger(revision.revision) || revision.revision < 1)
            throw new TypeError("Invalid Authless addon revision response.");
          return decoded.value;
        },
        body: JSON.stringify({ expectedRevision: input.expectedRevision }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: retireAppCommerceAddonRevisionOperation,
        path
      });
    },
    async createMeter(input) {
      const path = replacePath(createAppCommerceMeterOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        decode: async (response) => {
          const decoded = decodeAppCommerceMeterEnvelope(await response.json());
          if (!decoded.ok || decoded.value.data.id.length === 0)
            throw new TypeError("Invalid Authless meter response.");
          return decoded.value;
        },
        body: JSON.stringify({
          aggregation: input.aggregation,
          key: input.key,
          name: input.name,
          unit: input.unit
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommerceMeterOperation,
        path
      });
    },
    async publishPlan(input) {
      const path = replacePath(publishAppCommercePlanOperation.path, {
        appId: input.appId,
        environment: input.environment,
        planId: input.planId,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        ...input.expectedRevision === undefined ? {} : {
          body: JSON.stringify({
            expectedRevision: input.expectedRevision
          })
        },
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: publishAppCommercePlanOperation,
        path
      });
    },
    async getPublisherAccounting(input) {
      const path = replacePath(getAppCommercePublisherAccountingOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: getAppCommercePublisherAccountingOperation,
        path
      });
    },
    async releasePublisherReserves(input) {
      assertTreasurySimulationEnvironment(input.environment);
      const path = replacePath(releaseAppCommercePublisherReservesOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: releaseAppCommercePublisherReservesOperation,
        path
      });
    },
    async createSettlement(input) {
      assertTreasurySimulationEnvironment(input.environment);
      const path = replacePath(createAppCommerceSettlementOperation.path, {
        appId: input.appId,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createAppCommerceSettlementOperation,
        path
      });
    },
    async simulatePayout(input) {
      assertTreasurySimulationEnvironment(input.environment);
      const path = replacePath(simulateAppCommercePayoutOperation.path, {
        appId: input.appId,
        environment: input.environment,
        settlementId: input.settlementId,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: simulateAppCommercePayoutOperation,
        path
      });
    },
    async recordUsage(input) {
      const path = replacePath(recordAppCommerceUsageOperation.path, {
        appId: input.appId,
        customerRef: input.customerRef,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        body: JSON.stringify({
          meterKey: input.meterKey,
          quantity: input.quantity
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: recordAppCommerceUsageOperation,
        path
      });
    },
    async requestRefund(input) {
      const path = replacePath(requestAppCommerceRefundOperation.path, {
        appId: input.appId,
        environment: input.environment,
        invoiceId: input.invoiceId,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        body: JSON.stringify({
          amountMinor: input.amountMinor,
          currency: input.currency,
          paymentId: input.paymentId
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: requestAppCommerceRefundOperation,
        path
      });
    },
    async listCatalog(input) {
      const path = replacePath(listPersonalCommerceCatalogOperation.path, {
        appId: input.appId
      });
      const query2 = input.environment ? `?environment=${encodeURIComponent(input.environment)}` : "";
      return transport.execute({
        correlationId: input.correlationId,
        operation: listPersonalCommerceCatalogOperation,
        path: `${path}${query2}`
      });
    },
    async getEntitlements(input) {
      const path = replacePath(getAppCommerceEntitlementsOperation.path, {
        appId: input.appId,
        customerRef: input.customerRef,
        environment: input.environment,
        workspaceId: input.workspaceId
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: getAppCommerceEntitlementsOperation,
        path
      });
    },
    async listSubscriptions(input) {
      return transport.execute({
        correlationId: input.correlationId,
        operation: listPersonalCommerceSubscriptionsOperation,
        path: `${listPersonalCommerceSubscriptionsOperation.path}${pageQuery(input)}`
      });
    },
    async listAddonOrders(input) {
      if (input.purpose === "retained_billing" && input.payerCustomerId === undefined)
        throw new TypeError("Retained commerce reads require payerCustomerId.");
      const query2 = new URLSearchParams;
      for (const name2 of [
        "appId",
        "environment",
        "customerWorkspaceId",
        "payerKind",
        "purpose"
      ]) {
        const value = input[name2];
        if (value !== undefined)
          query2.set(name2, value);
      }
      if (input.payerCustomerId !== undefined)
        query2.set("payerCustomerId", input.payerCustomerId);
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      return transport.execute({
        correlationId: input.correlationId,
        operation: listPersonalAddonOrdersOperation,
        path: `${listPersonalAddonOrdersOperation.path}?${query2.toString()}`
      });
    },
    async cancelAddonOrder(input) {
      const path = replacePath(cancelPersonalAddonOrderOperation.path, {
        orderId: input.orderId
      });
      return transport.execute({
        body: JSON.stringify({
          ...input.commerceContext === undefined ? {} : contextBody(input.commerceContext),
          atPeriodEnd: input.atPeriodEnd ?? true
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: cancelPersonalAddonOrderOperation,
        path
      });
    },
    async requestAddonRefund(input) {
      const path = replacePath(requestAppCommerceAddonRefundOperation.path, {
        workspaceId: input.workspaceId,
        appId: input.appId,
        environment: input.environment,
        orderId: input.orderId
      });
      return transport.execute({
        body: JSON.stringify({
          amountMinor: input.amountMinor,
          currency: input.currency
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: requestAppCommerceAddonRefundOperation,
        path
      });
    },
    async requestPlanPurchaseRefund(input) {
      const path = replacePath(requestAppCommercePlanPurchaseRefundOperation.path, {
        workspaceId: input.workspaceId,
        appId: input.appId,
        environment: input.environment,
        purchaseId: input.purchaseId
      });
      return transport.execute({
        body: JSON.stringify({
          amountMinor: input.amountMinor,
          currency: input.currency
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: requestAppCommercePlanPurchaseRefundOperation,
        path
      });
    },
    async listReversalReconciliations(input) {
      const path = replacePath(listAppCommerceReversalReconciliationsOperation.path, {
        workspaceId: input.workspaceId,
        appId: input.appId,
        environment: input.environment
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: listAppCommerceReversalReconciliationsOperation,
        path
      });
    },
    async getReversalCandidates(input) {
      const path = replacePath(getAppCommerceReversalCandidatesOperation.path, {
        workspaceId: input.workspaceId,
        appId: input.appId,
        environment: input.environment,
        decisionKey: input.decisionKey
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: getAppCommerceReversalCandidatesOperation,
        path
      });
    },
    async resolveReversalReconciliation(input) {
      const path = replacePath(resolveAppCommerceReversalReconciliationOperation.path, {
        workspaceId: input.workspaceId,
        appId: input.appId,
        environment: input.environment,
        decisionKey: input.decisionKey
      });
      return transport.execute({
        body: JSON.stringify({ allocations: input.allocations }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: resolveAppCommerceReversalReconciliationOperation,
        path
      });
    },
    async getCredits(input) {
      const query2 = new URLSearchParams({
        meterKey: input.meterKey,
        unit: input.unit,
        ...input.appId ? { appId: input.appId } : {},
        ...input.environment ? { environment: input.environment } : {},
        ...input.customerWorkspaceId ? { customerWorkspaceId: input.customerWorkspaceId } : {},
        ...input.payerKind ? { payerKind: input.payerKind } : {},
        ...input.payerCustomerId ? { payerCustomerId: input.payerCustomerId } : {},
        ...input.cursor ? { cursor: input.cursor } : {},
        ...input.pageSize ? { pageSize: String(input.pageSize) } : {}
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: getPersonalCommerceCreditsOperation,
        path: `${getPersonalCommerceCreditsOperation.path}?${query2.toString()}`
      });
    },
    async listCreditPools(input) {
      const query2 = new URLSearchParams({
        ...input.appId ? { appId: input.appId } : {},
        ...input.environment ? { environment: input.environment } : {},
        ...input.customerWorkspaceId ? { customerWorkspaceId: input.customerWorkspaceId } : {},
        ...input.payerKind ? { payerKind: input.payerKind } : {},
        ...input.payerCustomerId ? { payerCustomerId: input.payerCustomerId } : {},
        ...input.cursor ? { cursor: input.cursor } : {},
        ...input.pageSize ? { pageSize: String(input.pageSize) } : {}
      });
      return transport.execute({
        correlationId: input.correlationId,
        operation: listPersonalCommerceCreditPoolsOperation,
        path: `${listPersonalCommerceCreditPoolsOperation.path}?${query2.toString()}`
      });
    },
    async listContextChoices(input) {
      return transport.execute({
        correlationId: input.correlationId,
        operation: listPersonalCommerceContextChoicesOperation,
        path: `${listPersonalCommerceContextChoicesOperation.path}${contextChoiceQuery(input)}`
      });
    },
    async createCheckout(input) {
      return transport.execute({
        body: JSON.stringify({
          acceptedTermsDigest: input.acceptedTermsDigest,
          addOns: input.addOns,
          appId: input.appId,
          environment: input.environment,
          planKey: input.planKey,
          quantity: input.quantity,
          returnUrl: input.returnUrl,
          commerceContext: input.commerceContext
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createPersonalCommerceCheckoutOperation,
        path: createPersonalCommerceCheckoutOperation.path
      });
    },
    async createAddonOrder(input) {
      return transport.execute({
        body: JSON.stringify({
          addonRevisionId: input.addonRevisionId,
          appId: input.appId,
          environment: input.environment,
          quantity: input.quantity,
          commerceContext: input.commerceContext
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createPersonalCommerceAddonOrderOperation,
        path: createPersonalCommerceAddonOrderOperation.path
      });
    },
    async getAddonOrder(input) {
      const path = replacePath(getPersonalCommerceAddonOrderOperation.path, {
        orderId: input.orderId
      });
      const query2 = new URLSearchParams({ appId: input.appId });
      if (input.environment !== undefined)
        query2.set("environment", input.environment);
      query2.set("customerWorkspaceId", input.customerWorkspaceId);
      query2.set("payerKind", input.payerKind);
      if (input.payerCustomerId !== undefined)
        query2.set("payerCustomerId", input.payerCustomerId);
      return transport.execute({
        correlationId: input.correlationId,
        operation: getPersonalCommerceAddonOrderOperation,
        path: `${path}?${query2.toString()}`
      });
    },
    async createAddonOrderCheckout(input) {
      const path = replacePath(createPersonalCommerceAddonOrderCheckoutOperation.path, { orderId: input.orderId });
      return transport.execute({
        body: JSON.stringify({
          acceptedTermsDigest: input.acceptedTermsDigest,
          returnUrl: input.returnUrl,
          commerceContext: input.commerceContext
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createPersonalCommerceAddonOrderCheckoutOperation,
        path
      });
    },
    async completeAddonOrderCheckout(input) {
      const path = replacePath(completePersonalCommerceAddonOrderCheckoutOperation.path, { orderId: input.orderId });
      return transport.execute({
        body: JSON.stringify({
          checkoutRef: input.checkoutRef,
          commerceContext: input.commerceContext
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: completePersonalCommerceAddonOrderCheckoutOperation,
        path
      });
    },
    async createQuote(input) {
      return transport.execute({
        body: JSON.stringify({
          appId: input.appId,
          addOns: input.addOns,
          discountCode: input.discountCode,
          environment: input.environment,
          planKey: input.planKey,
          quantity: input.quantity,
          ...contextBody(input.commerceContext)
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createPersonalCommerceQuoteOperation,
        path: createPersonalCommerceQuoteOperation.path
      });
    },
    async acceptQuote(input) {
      const path = replacePath(acceptPersonalCommerceQuoteOperation.path, {
        quoteId: input.quoteId
      });
      return transport.execute({
        body: JSON.stringify({
          termsDigest: input.termsDigest,
          ...contextBody(input.commerceContext)
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: acceptPersonalCommerceQuoteOperation,
        path
      });
    },
    async completeCheckout(input) {
      const path = replacePath(completePersonalCommerceCheckoutOperation.path, input);
      return transport.execute({
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: completePersonalCommerceCheckoutOperation,
        path
      });
    },
    async changeSubscription(input) {
      const path = replacePath(changePersonalCommerceSubscriptionOperation.path, {
        subscriptionRef: input.subscriptionRef
      });
      return transport.execute({
        body: JSON.stringify({
          addOns: input.addOns,
          effectiveAt: input.effectiveAt,
          planKey: input.planKey,
          quantity: input.quantity,
          ...contextBody(input.commerceContext)
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: changePersonalCommerceSubscriptionOperation,
        path
      });
    },
    async cancelSubscription(input) {
      const path = replacePath(cancelPersonalCommerceSubscriptionOperation.path, { subscriptionRef: input.subscriptionRef });
      return transport.execute({
        body: JSON.stringify({
          ...contextBody(input.commerceContext),
          ...input.retainedCustomerId === undefined ? {} : { retainedCustomerId: input.retainedCustomerId }
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: cancelPersonalCommerceSubscriptionOperation,
        path
      });
    },
    async resumeSubscription(input) {
      const path = replacePath(resumePersonalCommerceSubscriptionOperation.path, { subscriptionRef: input.subscriptionRef });
      return transport.execute({
        body: JSON.stringify(contextBody(input.commerceContext)),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: resumePersonalCommerceSubscriptionOperation,
        path
      });
    },
    async listInvoices(input) {
      return transport.execute({
        correlationId: input.correlationId,
        operation: listPersonalCommerceInvoicesOperation,
        path: `${listPersonalCommerceInvoicesOperation.path}${pageQuery(input, input.subscriptionId)}`
      });
    },
    async requestPersonalRefund(input) {
      const path = replacePath(requestPersonalRefundOperation.path, {
        invoiceId: input.invoiceId
      });
      return transport.execute({
        body: JSON.stringify({
          subscriptionId: input.subscriptionId,
          amountMinor: input.amountMinor,
          currency: input.currency,
          ...contextBody(input.commerceContext)
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: requestPersonalRefundOperation,
        path
      });
    },
    async createPortalSession(input) {
      return transport.execute({
        body: JSON.stringify({
          appId: input.appId,
          returnUrl: input.returnUrl,
          ...contextBody(input.commerceContext)
        }),
        correlationId: input.correlationId,
        operation: createPersonalCommercePortalSessionOperation,
        path: createPersonalCommercePortalSessionOperation.path
      });
    }
  };
}
var membershipPath = (template, input) => template.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{membershipId}", encodeURIComponent(input.membershipId));
function createAppMembershipClient(transport) {
  return {
    async changeStatus(input) {
      return transport.execute({
        body: JSON.stringify({
          action: input.action,
          confirmed: input.confirmed,
          expectedVersion: input.expectedVersion,
          reason: input.reason
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedVersion}"`
        },
        operation: changeAppMembershipStatusOperation,
        path: membershipPath(changeAppMembershipStatusOperation.path, input)
      });
    },
    async get(input) {
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getAppMembershipOperation,
        path: membershipPath(getAppMembershipOperation.path, input)
      });
      return body.membership;
    },
    async invite(input) {
      const path = inviteAppMembershipOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          customerReference: input.customerReference,
          email: input.email
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: inviteAppMembershipOperation,
        path
      });
    },
    async list(input) {
      const query2 = new URLSearchParams;
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      if (input.query !== undefined)
        query2.set("query", input.query);
      if (input.status !== undefined)
        query2.set("status", input.status);
      const suffix = query2.size === 0 ? "" : `?${query2}`;
      const path = listAppMembershipsOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId));
      return transport.execute({
        correlationId: input.correlationId,
        operation: listAppMembershipsOperation,
        path: `${path}${suffix}`
      });
    }
  };
}
function createAppAccessClient(transport) {
  return {
    async get(input) {
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getAppMembershipAccessOperation,
        path: membershipPath(getAppMembershipAccessOperation.path, input)
      });
      return body.access;
    },
    async grantRole(input) {
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          expectedDefinitionVersion: input.expectedDefinitionVersion,
          key: input.key,
          source: input.source
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedDefinitionVersion}"`
        },
        operation: grantAppRoleOperation,
        path: membershipPath(grantAppRoleOperation.path, input)
      });
    },
    async grantEntitlement(input) {
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          expectedDefinitionVersion: input.expectedDefinitionVersion,
          expiresAt: input.expiresAt,
          key: input.key,
          source: input.source
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedDefinitionVersion}"`
        },
        operation: grantAppEntitlementOperation,
        path: membershipPath(grantAppEntitlementOperation.path, input)
      });
    },
    async revokeEntitlement(input) {
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          expectedGrantVersion: input.expectedGrantVersion
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedGrantVersion}"`
        },
        operation: revokeAppEntitlementOperation,
        path: membershipPath(revokeAppEntitlementOperation.path, input).replace("{grantId}", encodeURIComponent(input.grantId))
      });
    },
    async revokeRole(input) {
      return transport.execute({
        body: JSON.stringify({
          confirmed: input.confirmed,
          expectedGrantVersion: input.expectedGrantVersion
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedGrantVersion}"`
        },
        operation: revokeAppRoleOperation,
        path: membershipPath(revokeAppRoleOperation.path, input).replace("{grantId}", encodeURIComponent(input.grantId))
      });
    }
  };
}
function createMerchantClient(transport) {
  return {
    async get(input) {
      const path = getWorkspaceMerchantProfileOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getWorkspaceMerchantProfileOperation,
        path
      });
      return body.data;
    },
    async save(input) {
      const path = saveWorkspaceMerchantProfileOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const request = {
        country: input.country,
        legalName: input.legalName
      };
      const body = await transport.execute({
        body: JSON.stringify(request),
        correlationId: input.correlationId,
        operation: saveWorkspaceMerchantProfileOperation,
        path
      });
      return body.data;
    }
  };
}
var operation2 = {
  authorization: "app-credential",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/sessions/validate",
  retrySafety: "safe"
};
function createOnlineSessionClient(transport) {
  return {
    validate: async (input) => {
      if (!input.sessionReference)
        throw new TypeError("sessionReference is required.");
      const path = operation2.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{environment}", encodeURIComponent(input.environment));
      const result = await transport.execute({
        body: JSON.stringify({ sessionReference: input.sessionReference }),
        correlationId: input.correlationId,
        operation: operation2,
        path
      });
      if (!result || typeof result !== "object" || Array.isArray(result))
        throw new Error("Online session response was invalid.");
      const record2 = result;
      const status = record2.status;
      if (status === "compliant") {
        if (typeof record2.sessionId !== "string" || typeof record2.policyVersion !== "number" || !Number.isSafeInteger(record2.policyVersion))
          throw new Error("Online session response was invalid.");
        return {
          status,
          sessionId: record2.sessionId,
          policyVersion: record2.policyVersion
        };
      }
      if (status === "interaction_required") {
        if (typeof record2.sessionId !== "string" || typeof record2.policyVersion !== "number" || !Number.isSafeInteger(record2.policyVersion) || record2.reason !== "consent" && record2.reason !== "proof")
          throw new Error("Online session response was invalid.");
        return {
          status,
          sessionId: record2.sessionId,
          policyVersion: record2.policyVersion,
          reason: record2.reason
        };
      }
      if (status === "denied" || status === "expired") {
        if (record2.sessionId !== null && typeof record2.sessionId !== "string" || record2.policyVersion !== null || typeof record2.reason !== "string" || record2.reason.length === 0)
          throw new Error("Online session response was invalid.");
        const sessionId = typeof record2.sessionId === "string" ? record2.sessionId : null;
        return {
          status,
          sessionId,
          policyVersion: null,
          reason: record2.reason
        };
      }
      throw new Error("Online session response was invalid.");
    }
  };
}
var operation3 = (method, path, retrySafety) => ({
  authorization: "session-or-workspace-service",
  method,
  path,
  retrySafety
});
var paths = {
  base: "/workspaces/{workspaceId}/apps/{appId}/{environment}/policy",
  history: "/workspaces/{workspaceId}/apps/{appId}/{environment}/policy/history"
};
var replace = (path, input) => path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{appId}", encodeURIComponent(input.appId)).replace("{environment}", encodeURIComponent(input.environment));
function createPolicyClient(transport) {
  return {
    async get(input) {
      const response = await transport.execute({
        correlationId: input.correlationId,
        operation: operation3("GET", paths.base, "safe"),
        path: replace(paths.base, input)
      });
      return response.policy;
    },
    async history(input) {
      const query2 = new URLSearchParams;
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      const suffix = query2.size ? `?${query2}` : "";
      const response = await transport.execute({
        correlationId: input.correlationId,
        operation: operation3("GET", paths.history, "safe"),
        path: `${replace(paths.history, input)}${suffix}`
      });
      if ("history" in response && response.history)
        return response.history;
      if (!("items" in response) || !Array.isArray(response.items))
        throw new Error("Policy history response was invalid.");
      return response;
    },
    async revision(input) {
      const response = await transport.execute({
        correlationId: input.correlationId,
        operation: operation3("GET", `${paths.history}/{version}`, "safe"),
        path: `${replace(paths.history, input)}/${encodeURIComponent(String(input.version))}`
      });
      return "found" in response && response.found && response.version ? response.version : response;
    },
    async saveDraft(input) {
      const body = await transport.execute({
        body: JSON.stringify({
          definition: input.definition,
          expectedDraftVersion: input.expectedDraftVersion
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedDraftVersion}"`
        },
        operation: operation3("PUT", paths.base, "unsafe"),
        path: replace(paths.base, input)
      });
      return body.policy;
    },
    async activate(input) {
      const path = `${replace(paths.base, input)}/activate`;
      const body = await transport.execute({
        body: JSON.stringify({
          confirmed: true,
          expectedDraftVersion: input.expectedDraftVersion
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedDraftVersion}"`
        },
        operation: operation3("POST", path, "unsafe"),
        path
      });
      return body.policy;
    },
    async restore(input) {
      const path = `${replace(paths.history, input)}/${encodeURIComponent(String(input.version))}/restore`;
      const body = await transport.execute({
        body: JSON.stringify({
          expectedDraftVersion: input.expectedDraftVersion
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedDraftVersion}"`
        },
        operation: operation3("POST", path, "unsafe"),
        path
      });
      return body.policy;
    }
  };
}
var authOperation = (method, path, retrySafety) => ({
  authorization: "session-or-workspace-service",
  method,
  path,
  retrySafety
});
var root = (workspaceId) => `/workspaces/${encodeURIComponent(workspaceId)}`;
var principalPath = (workspaceId) => `${root(workspaceId)}/service-principals`;
var credentialsPath = (workspaceId, principalId) => `${principalPath(workspaceId)}/${encodeURIComponent(principalId)}/credentials`;
function createWorkspaceCredentialClient(transport) {
  return {
    async listPrincipals(input) {
      const path = principalPath(input.workspaceId);
      return transport.execute({
        correlationId: input.correlationId,
        operation: authOperation("GET", path, "safe"),
        path
      });
    },
    async getPrincipal(input) {
      const path = `${principalPath(input.workspaceId)}/${encodeURIComponent(input.principalId)}`;
      const response = await transport.execute({
        correlationId: input.correlationId,
        operation: authOperation("GET", path, "safe"),
        path
      });
      return "principal" in response ? response.principal : response;
    },
    async createPrincipal(input) {
      const path = principalPath(input.workspaceId);
      const response = await transport.execute({
        body: JSON.stringify({
          name: input.name,
          restrictions: input.restrictions,
          scopes: input.scopes
        }),
        correlationId: input.correlationId,
        operation: authOperation("POST", path, "unsafe"),
        path
      });
      return "principal" in response ? response.principal : response;
    },
    async changePrincipalStatus(input) {
      const path = `${principalPath(input.workspaceId)}/${encodeURIComponent(input.principalId)}/status`;
      const response = await transport.execute({
        body: JSON.stringify({
          expectedVersion: input.expectedVersion,
          status: input.status
        }),
        correlationId: input.correlationId,
        operation: authOperation("POST", path, "unsafe"),
        path
      });
      return "principal" in response ? response.principal : response;
    },
    async issue(input) {
      const path = credentialsPath(input.workspaceId, input.principalId);
      return transport.execute({
        body: JSON.stringify({
          expiresAt: input.expiresAt ?? null,
          name: input.name,
          restrictions: input.restrictions,
          scopes: input.scopes
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: authOperation("POST", path, "unsafe"),
        path
      });
    },
    async list(input) {
      const path = credentialsPath(input.workspaceId, input.principalId);
      return transport.execute({
        correlationId: input.correlationId,
        operation: authOperation("GET", path, "safe"),
        path
      });
    },
    async rotate(input) {
      const path = `${credentialsPath(input.workspaceId, input.principalId)}/${encodeURIComponent(input.credentialId)}/rotate`;
      return transport.execute({
        body: JSON.stringify({
          expiresAt: input.expiresAt ?? null,
          expectedVersion: input.expectedVersion,
          overlapSeconds: input.overlapSeconds
        }),
        correlationId: input.correlationId,
        headers: {
          "idempotency-key": input.idempotencyKey,
          "if-match": `"${input.expectedVersion}"`
        },
        operation: authOperation("POST", path, "unsafe"),
        path
      });
    },
    async revoke(input) {
      const path = `${credentialsPath(input.workspaceId, input.principalId)}/${encodeURIComponent(input.credentialId)}/revoke`;
      const response = await transport.execute({
        body: JSON.stringify({ expectedVersion: input.expectedVersion }),
        correlationId: input.correlationId,
        operation: authOperation("POST", path, "unsafe"),
        path
      });
      return "credential" in response ? response.credential : response;
    }
  };
}
function createWorkspaceClient(transport) {
  return {
    async create(input) {
      const body = await transport.execute({
        body: JSON.stringify({
          name: input.name,
          ...input.termsAccepted === true ? { termsAccepted: true } : {}
        }),
        correlationId: input.correlationId,
        headers: { "idempotency-key": input.idempotencyKey },
        operation: createWorkspaceOperation,
        path: createWorkspaceOperation.path
      });
      return body.workspace;
    },
    async get(input) {
      const path = getWorkspaceOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: getWorkspaceOperation,
        path
      });
      return body.workspace;
    },
    async getCapabilities(input) {
      const path = inspectWorkspaceCapabilitiesOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const body = await transport.execute({
        correlationId: input.correlationId,
        operation: inspectWorkspaceCapabilitiesOperation,
        path
      });
      return body.capabilities;
    },
    async list(input) {
      const query2 = new URLSearchParams;
      if (input.cursor !== undefined)
        query2.set("cursor", input.cursor);
      if (input.limit !== undefined)
        query2.set("limit", String(input.limit));
      const suffix = query2.size === 0 ? "" : `?${query2}`;
      return transport.execute({
        correlationId: input.correlationId,
        operation: listWorkspacesOperation,
        path: `${listWorkspacesOperation.path}${suffix}`
      });
    },
    async issueAvatarIntent(input) {
      const path = issueWorkspaceAvatarIntentOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      return transport.execute({
        correlationId: crypto.randomUUID(),
        operation: issueWorkspaceAvatarIntentOperation,
        path
      });
    },
    async uploadAvatar(input) {
      const path = uploadWorkspaceAvatarOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId)).replace("{intentId}", encodeURIComponent(input.intentId));
      return transport.execute({
        body: input.body,
        correlationId: crypto.randomUUID(),
        headers: { "content-type": input.contentType },
        operation: uploadWorkspaceAvatarOperation,
        path
      });
    },
    async attachAvatar(input) {
      const path = attachWorkspaceAvatarOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const body = await transport.execute({
        body: JSON.stringify({
          assetId: input.assetId,
          assetRevision: input.assetRevision,
          expected: input.expected
        }),
        correlationId: crypto.randomUUID(),
        operation: attachWorkspaceAvatarOperation,
        path
      });
      return body.avatar;
    },
    async removeAvatar(input) {
      const path = removeWorkspaceAvatarOperation.path.replace("{workspaceId}", encodeURIComponent(input.workspaceId));
      const body = await transport.execute({
        body: JSON.stringify({ expected: input.expected }),
        correlationId: crypto.randomUUID(),
        operation: removeWorkspaceAvatarOperation,
        path
      });
      return body.avatar;
    }
  };
}
var appSessionCookie = Object.freeze({
  name: "__Host-custom_app_session",
  httpOnly: true,
  path: "/",
  sameSite: "lax",
  secure: true
});
if (typeof window !== "undefined") {
  throw new Error("@authless/server is server-only. Move this import to server code. Use @authless/browser for browser authorization.");
}
function createAuthlessServerClient(options) {
  const transport = createAuthlessTransport(options);
  return {
    auditEvents: createAuditClient(transport),
    appAccess: createAppAccessClient(transport),
    appMemberships: createAppMembershipClient(transport),
    bulkAccess: createBulkAccessClient(transport),
    apps: createAppClient(transport),
    appProfiles: createAppProfilesClient(transport),
    appCustomerWorkspaces: createAppCustomerWorkspacesClient(transport),
    billing: createBillingClient(transport),
    merchant: createMerchantClient(transport),
    commerce: createCommerceClient(transport),
    workspaces: createWorkspaceClient(transport),
    policies: createPolicyClient(transport),
    workspaceCredentials: createWorkspaceCredentialClient(transport),
    onlineSessions: createOnlineSessionClient(transport)
  };
}

// src/oauth-client.ts
import { createServer } from "http";

// src/secure-store.ts
var service = "authless-cli";
function secrets() {
  const runtime = globalThis.Bun;
  if (!runtime?.secrets)
    throw new Error("Secure credential storage requires the Bun runtime (Bun.secrets); refusing a plaintext fallback.");
  return runtime.secrets;
}
async function readSecret(name2) {
  return secrets().get({ name: name2, service });
}
async function writeSecret(name2, value) {
  if (!value)
    throw new Error("Refusing to store an empty credential");
  await secrets().set({ name: name2, service, value });
}
async function removeSecret(name2) {
  await secrets().delete({ name: name2, service });
}

// src/oauth-client.ts
var storeNames = {
  management: "oauth-management",
  mcp: "oauth-mcp"
};
var defaultClientId = "authless-cli";
var defaultResource = "https://api.authle.ss/management";
var defaultIssuer = "https://sign.authle.ss/management";
var defaultScope = "workspace:read";
var supportedScopes = [
  "workspace:read",
  "commerce:read",
  "commerce:write",
  "billing:read",
  "billing:write"
];
function oauthResourceForUrl(value) {
  const url = validateHttpsUrl(value, "OAuth resource");
  if (url.pathname !== "/management" && url.pathname !== "/mcp")
    throw new Error("OAuth resource must end at /management or /mcp");
  return url.pathname === "/mcp" ? "mcp" : "management";
}
function oauthStoreNameForResource(resource) {
  return storeNames[oauthResourceForUrl(resource)];
}
function oauthStoreForResource(resource) {
  const name2 = oauthStoreNameForResource(resource);
  return {
    read: () => readSecret(name2),
    write: (value) => writeSecret(name2, value),
    remove: () => removeSecret(name2)
  };
}
function validateHttpsUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback)
    throw new Error(`${label} must use HTTPS outside loopback`);
  if (url.username || url.password || url.search || url.hash)
    throw new Error(`${label} must not contain credentials, query, or fragment`);
  return url;
}
function validateOAuthEndpoints(issuer, resource) {
  const issuerUrl = validateHttpsUrl(issuer, "OAuth issuer");
  const resourceUrl = validateHttpsUrl(resource, "OAuth resource");
  if (issuerUrl.pathname !== "/management")
    throw new Error("OAuth issuer must end at /management");
  oauthResourceForUrl(resourceUrl.toString());
}
function randomUrlSafe(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Buffer.from(data).toString("base64url");
}
function safeJson(value) {
  if (!value || typeof value !== "object")
    throw new Error("OAuth response was not an object");
  return value;
}
function normalizeScope(value) {
  const requested = value.split(/\s+/u).filter(Boolean);
  if (requested.length === 0 || new Set(requested).size !== requested.length)
    return null;
  if (!requested.every((scope) => supportedScopes.includes(scope)))
    return null;
  return supportedScopes.filter((scope) => requested.includes(scope)).join(" ");
}
async function requestToken(endpoint, body, fetcher) {
  const response = await fetcher(endpoint, {
    method: "POST",
    body,
    redirect: "error",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded"
    },
    signal: AbortSignal.timeout(30000)
  });
  const payload = safeJson(await response.json().catch(() => null));
  if (!response.ok)
    throw new Error(`OAuth token request failed (${response.status})`);
  const accessToken = payload.access_token;
  if (typeof accessToken !== "string" || !accessToken)
    throw new Error("OAuth response did not contain an access token");
  if (payload.token_type !== "Bearer")
    throw new Error("OAuth response did not contain a Bearer token");
  const expires = payload.expires_in;
  if (typeof expires !== "number" || !Number.isFinite(expires) || expires <= 0)
    throw new Error("OAuth response did not contain a valid expiry");
  const requestedScope = String(body.get("scope") ?? defaultScope);
  if (payload.scope !== requestedScope)
    throw new Error("OAuth response scope did not match the requested scope");
  return {
    accessToken,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : undefined,
    expiresAt: Date.now() + Math.max(1, expires - 30) * 1000,
    issuer: endpoint.replace(/\/oauth\/token$/u, ""),
    resource: String(body.get("resource") ?? defaultResource),
    scope: requestedScope,
    clientId: String(body.get("client_id") ?? defaultClientId),
    workspaceId: typeof payload.workspace_id === "string" && /^[A-Za-z0-9_-]{4,128}$/u.test(payload.workspace_id) ? payload.workspace_id : undefined
  };
}
async function loginOAuth(input) {
  const issuer = input.issuer ?? defaultIssuer;
  const clientId = input.clientId ?? defaultClientId;
  const resource = input.resource ?? defaultResource;
  const scope = normalizeScope(input.scope ?? defaultScope);
  if (!scope)
    throw new Error(`OAuth scope must contain only: ${supportedScopes.join(", ")}`);
  validateOAuthEndpoints(issuer, resource);
  const workspaceId = input.workspaceId;
  const verifier = randomUrlSafe();
  const state = randomUrlSafe(24);
  const nonce = randomUrlSafe(24);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = Buffer.from(digest).toString("base64url");
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not bind OAuth callback");
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;
  const authorization = new URL(`${issuer}/oauth/authorize`);
  const authorizationParams = new URLSearchParams({
    client_id: clientId,
    code_challenge: challenge,
    code_challenge_method: "S256",
    redirect_uri: redirectUri,
    resource,
    response_type: "code",
    scope,
    state,
    nonce
  });
  if (workspaceId)
    authorizationParams.set("workspace_id", workspaceId);
  authorization.search = authorizationParams.toString();
  let timer;
  const callback = new Promise((resolve, reject) => {
    let settled = false;
    timer = setTimeout(() => reject(new Error("OAuth callback timed out")), input.timeoutMs ?? 600000);
    server.on("request", (request, response) => {
      if (settled) {
        response.writeHead(409).end();
        return;
      }
      if (request.method !== "GET") {
        response.writeHead(405, { allow: "GET" }).end("Method not allowed");
        return;
      }
      const url = new URL(request.url ?? "/", redirectUri);
      if (url.hostname !== "127.0.0.1" || url.port !== String(address.port)) {
        response.writeHead(400).end();
        return;
      }
      if (url.pathname !== "/callback") {
        response.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== state) {
        settled = true;
        clearTimeout(timer);
        response.writeHead(400).end("Invalid OAuth state");
        reject(new Error("OAuth state mismatch"));
        return;
      }
      const error = url.searchParams.get("error");
      if (error) {
        settled = true;
        clearTimeout(timer);
        response.writeHead(400).end("OAuth authorization failed");
        reject(new Error("OAuth authorization was denied"));
        return;
      }
      const code2 = url.searchParams.get("code");
      if (!code2) {
        settled = true;
        clearTimeout(timer);
        response.writeHead(400).end("Missing authorization code");
        reject(new Error("OAuth callback did not contain a code"));
        return;
      }
      clearTimeout(timer);
      settled = true;
      response.writeHead(200, { "content-type": "text/plain" }).end("Authentication complete. You can close this window.");
      resolve(code2);
    });
  });
  const authorizationUrl = authorization.toString();
  let code;
  try {
    input.onAuthorizationUrl?.(authorizationUrl);
    await (input.openBrowser ? input.openBrowser(authorizationUrl) : Promise.resolve());
    code = await callback;
  } finally {
    if (timer)
      clearTimeout(timer);
    server.close();
  }
  const token = await requestToken(`${issuer}/oauth/token`, new URLSearchParams({
    client_id: clientId,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    resource,
    scope
  }), input.fetcher ?? fetch);
  token.clientId = clientId;
  token.workspaceId ??= workspaceId;
  await (input.store ?? oauthStoreForResource(resource)).write(JSON.stringify(token));
  return token;
}
async function readOAuth(store = oauthStoreForResource(defaultResource)) {
  const raw = await store.read();
  if (!raw)
    return null;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object")
      throw new Error;
    const record2 = value;
    if (typeof record2.accessToken !== "string" || !record2.accessToken || typeof record2.issuer !== "string" || typeof record2.resource !== "string" || typeof record2.scope !== "string" || !normalizeScope(record2.scope) || typeof record2.expiresAt !== "number" || !Number.isFinite(record2.expiresAt) || typeof record2.clientId !== "string" || record2.clientId !== defaultClientId)
      throw new Error;
    validateOAuthEndpoints(record2.issuer, record2.resource);
    if (record2.refreshToken !== undefined && typeof record2.refreshToken !== "string")
      throw new Error;
    return {
      accessToken: record2.accessToken,
      ...record2.refreshToken ? { refreshToken: record2.refreshToken } : {},
      expiresAt: record2.expiresAt,
      issuer: record2.issuer,
      resource: record2.resource,
      scope: record2.scope,
      clientId: record2.clientId,
      ...typeof record2.workspaceId === "string" ? { workspaceId: record2.workspaceId } : {}
    };
  } catch {
    throw new Error("Stored OAuth credential is invalid; run auth login again");
  }
}
async function refreshOAuth(input, fetcher = fetch, store) {
  if (!input.refreshToken)
    throw new Error("No refresh token is stored");
  const next = await requestToken(`${input.issuer}/oauth/token`, new URLSearchParams({
    client_id: input.clientId,
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    resource: input.resource,
    scope: input.scope
  }), fetcher);
  next.issuer = input.issuer;
  next.workspaceId = input.workspaceId;
  next.clientId = input.clientId;
  next.refreshToken ??= input.refreshToken;
  await (store ?? oauthStoreForResource(input.resource)).write(JSON.stringify(next));
  return next;
}
async function logoutOAuth(input, fetcher = fetch, store) {
  const endpoint = `${input.issuer}/oauth/revoke`;
  const candidates = input.refreshToken ? [
    { token: input.refreshToken, hint: "refresh_token" },
    { token: input.accessToken, hint: "access_token" }
  ] : [{ token: input.accessToken, hint: "access_token" }];
  let revoked = false;
  for (const candidate of candidates) {
    try {
      const response = await fetcher(endpoint, {
        method: "POST",
        body: new URLSearchParams({
          token: candidate.token,
          token_type_hint: candidate.hint
        }),
        redirect: "error",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        signal: AbortSignal.timeout(30000)
      });
      if (response.ok) {
        revoked = true;
        break;
      }
    } catch {}
  }
  if (!revoked)
    throw new Error("OAuth revocation was not confirmed; credential was retained");
  await (store ?? oauthStoreForResource(input.resource)).remove();
}

// src/cli.ts
var help = `Authless CLI

Management API commands for humans, automation, and agents. Environment
credentials stay in the environment or an external secret manager; native OAuth
grants are stored in Bun's secure store and never printed.

Usage:
  authless [--base-url URL] <command> [options]

Commands:
  workspaces list                         List workspaces for the current session
  workspaces get --workspace ID           Read one workspace
  apps list --workspace ID                List apps in a workspace
  apps update --workspace ID --app ID --version N --yes
                                           Update app metadata with an If-Match version
  apps environment --workspace ID --app ID --environment test|production
                                           Read an app environment
  policy get|history|revision                    Inspect active and immutable policy revisions
  policy save|activate|restore                   Mutate policy with --yes and version preconditions
  credentials principal|issue|list|rotate|revoke  Manage scoped workspace keys
  principals list|get|status                      Manage workspace service principals
  memberships list --workspace ID --app ID
                                           List app memberships
  audit list --workspace ID                List audit events
  memberships get --workspace ID --app ID --membership ID
  memberships invite --workspace ID --app ID --email EMAIL --yes
  memberships status --workspace ID --app ID --membership ID --action ACTION
  apps create --workspace ID --name NAME --owner-email EMAIL --yes
  workspaces create --name NAME --yes
  app-workspaces list --connection ID [--limit N --cursor VALUE | --all]
  app-workspaces create --connection ID --environment-id ID --name NAME --yes
  app-workspaces get --connection ID --customer-workspace ID
  app-workspaces rename --connection ID --customer-workspace ID --name NAME --version N --yes
  app-workspaces configuration-get --connection ID --customer-workspace ID
  app-workspaces configuration-update --connection ID --customer-workspace ID --overrides JSON --version N --policy-revision N --yes
  app-workspaces policy-get --workspace ID --app ID --environment test|production
  app-workspaces policy-save --workspace ID --app ID --environment test|production --policy JSON --version N --yes
  app-workspaces policy-publish --workspace ID --app ID --environment test|production --version N --yes
  app-workspaces members-list|invitations-list --connection ID --customer-workspace ID
  app-workspaces invite --connection ID --customer-workspace ID --email EMAIL --roles JSON --expires-at ISO --expected-policy-revision N --yes
  app-workspaces invitation-revoke|invitation-resend|invitation-retry --connection ID --customer-workspace ID --invitation ID --expected-invitation-version N --yes
  app-workspaces member-suspend|member-remove --connection ID --customer-workspace ID --membership ID --expected-version N --yes
  app-workspaces member-resume --connection ID --customer-workspace ID --membership ID --expected-version N --expected-policy-revision N --yes
  app-workspaces member-leave --connection ID --customer-workspace ID --expected-version N --yes
  app-workspaces ownership-transfer --connection ID --customer-workspace ID --target-membership ID --expected-version N --expected-target-membership-version N --yes
  app-workspaces seats|seat-limit --connection ID --customer-workspace ID [--limit N --yes]
  app-workspaces roles-list|roles-create|roles-update|roles-deprecate|roles-assign|roles-remove --connection ID --customer-workspace ID
  app-workspaces permission-evaluate --connection ID --customer-workspace ID --action ACTION
  app-workspaces access-evaluate --connection ID --customer-workspace ID --action ACTION [--feature KEY --meter KEY --requested-units N --expected-revision JSON]
  app-workspaces invitation-preview|invitation-accept|invitation-decline --invitation ID (token from AUTHLESS_APP_WORKSPACE_INVITATION_TOKEN)
  commerce plans --workspace ID --app ID --environment test|production
  commerce view --workspace ID --app ID [--environment test|production]
                                           View one catalog and its customers (defaults to Test)
  commerce catalog --app ID [--environment test|production]
  commerce catalog-create --workspace ID --app ID --environment ENV --name NAME --currency CUR --yes
  commerce entitlements --workspace ID --app ID --environment ENV --customer-ref REF
  commerce plan-create --workspace ID --app ID --environment ENV --key KEY --name NAME --amount-micros N --currency CUR (--interval month|year|one_time|--occurrence N) [--trial-days N] [--included-meters JSON --meter-allowances JSON --seat-allowance JSON --settings JSON --periodic-allowances JSON] --yes
  commerce feature-create --workspace ID --app ID --environment ENV --key KEY --name NAME [--value-kind boolean|number|string] --yes
  commerce addon-create --workspace ID --app ID --environment ENV --key KEY --name NAME --amount-micros N --currency CUR (--interval month|year|one_time|--occurrence N) --yes
  commerce meter-create --workspace ID --app ID --environment ENV --key KEY --name NAME --unit UNIT [--aggregation sum|count|last] --yes
  commerce addon-draft-create --workspace ID --app ID --environment ENV --key KEY --name NAME --amount-micros N --currency CUR (--interval month|year|one_time|--occurrence N) --benefits JSON|@FILE --expiry JSON --eligibility JSON --standalone true|false --yes
  commerce addon-draft-update --workspace ID --app ID --environment ENV --addon ID --expected-revision N --amount-micros N --currency CUR (--interval month|year|one_time|--occurrence N) --benefits JSON|@FILE --expiry JSON --eligibility JSON --standalone true|false --yes
  commerce addon-publish|addon-retire --workspace ID --app ID --environment ENV --addon ID --expected-revision N --yes
  commerce publish --workspace ID --app ID --environment ENV --plan ID --yes
  commerce plan-update --workspace ID --app ID --environment ENV --plan ID --expected-revision N --key KEY --name NAME --amount-micros N --currency CUR (--interval month|year|one_time|--occurrence N) [--feature-types JSON --meter-allowances JSON --seat-allowance JSON --settings JSON --periodic-allowances JSON] --yes
  commerce plan-retire --workspace ID --app ID --environment ENV --plan ID --expected-revision N --yes
  commerce accounting|settle --workspace ID --app ID --environment test
  commerce reserves-release --workspace ID --app ID --environment test --yes
  commerce payout --workspace ID --app ID --environment test --settlement ID --yes (test mock only)
  commerce usage --workspace ID --app ID --environment ENV --customer-ref REF --meter-key KEY --quantity N --yes
  commerce refund --workspace ID --app ID --environment ENV --invoice ID --payment-id ID --currency CUR --amount-minor N --yes
  commerce subscriptions [--app ID]
  commerce credits --app ID --customer-workspace ID --payer-kind personal|workspace --meter-key KEY --unit UNIT [--payer-customer-id ID --cursor CURSOR --limit N]
  commerce credit-pools --app ID --customer-workspace ID --payer-kind personal|workspace [--payer-customer-id ID --cursor CURSOR --limit N]
  commerce invoices [--app ID]
  commerce context [--app ID] [--environment ID] [--purpose purchase|billing]
  commerce checkout --app ID --plan KEY --return-url URL --terms-digest DIGEST --yes
  commerce addon-order-create --addon-revision ID --quantity N --yes
  commerce addon-order --order ID
  commerce addon-order-checkout --order ID --return-url URL --terms-digest DIGEST --yes
  commerce addon-order-complete --order ID --checkout ID --yes (test mock only)
  commerce addon-orders --app ID --environment test|production --customer-workspace ID --payer-kind personal|workspace [--payer-customer-id ID] [--purpose workspace|retained_billing]
  commerce addon-order-cancel --order ID --yes [--at-period-end true|false]
  commerce addon-refund --workspace ID --app ID --environment ENV --order ID --amount-minor N --currency CUR --yes
  commerce plan-purchase-refund --workspace ID --app ID --environment ENV --purchase ID --amount-minor N --currency CUR --yes
  commerce reversals --workspace ID --app ID --environment ENV
  commerce reversal-candidates --workspace ID --app ID --environment ENV --decision-key KEY
  commerce reversal-resolve --workspace ID --app ID --environment ENV --decision-key KEY --allocations JSON --yes
  commerce quote --app ID --plan KEY [--quantity N]
  commerce quote-accept --quote ID --terms-digest DIGEST --yes
  commerce change --subscription ID --effective-at now|renewal --yes
  commerce cancel|resume --subscription ID --yes
  commerce portal --app ID --return-url URL
  commerce checkout-complete --checkout ID --yes (test mock only)
  commerce renewal --workspace ID --app ID --yes (test mock only)
  Buyer commerce context flags: --workspace ID --app ID --environment-id ID
  --customer-workspace ID --payer-kind personal|workspace
  [--payer-customer-id ID --customer-kind individual|organization]
  billing inspect --workspace ID
  billing change-review --workspace ID --plan launch|growth|scale --period monthly --yes
  billing change-authorize --workspace ID --change ID --yes
  billing cancellation-review --workspace ID --mode period_end|immediate --yes
  billing cancel --workspace ID --confirmation-token TOKEN --yes
  billing refund --workspace ID --invoice ID --amount-micros N --consumed-overage-micros N --category CATEGORY --yes
  merchant show --workspace ID
  merchant save --workspace ID --legal-name NAME --country ISO2 --yes
  access get|grant-role|grant-entitlement|revoke-role|revoke-entitlement
  auth status                              Show configured credential kind (safe)
  auth login                               Start PKCE login with a loopback callback
  auth refresh [--resource URL]            Rotate the stored refresh token
  auth logout [--resource URL]             Revoke and remove the stored grant
  mcp initialize                           Authenticate and initialize MCP
  mcp tools [--include-writes]            List MCP tools (read-only by default)
  mcp resources                           List MCP resources
  mcp read --uri URI                      Read one MCP resource
  mcp call --tool NAME --arguments JSON   Call one read-only MCP tool
  mcp preview --tool NAME --arguments JSON Preview approved commerce/billing change
  mcp apply --tool NAME --arguments JSON --yes Apply confirmed preview

Authentication:
  Set AUTHLESS_SESSION_TOKEN for personal profile commands and platform-session commands.
  Set AUTHLESS_APP_CREDENTIAL for delegated developer app commands.
  Set AUTHLESS_APP_CREDENTIAL for app-scoped membership commands.
  Set AUTHLESS_WORKSPACE_KEY for scoped workspace automation commands.
  Set AUTHLESS_API_URL to override https://api.authle.ss.
  Pass credentials through the environment or a secret manager. Do not pass them on argv.

Options:
  --base-url URL     API origin. Defaults to AUTHLESS_API_URL or https://api.authle.ss
  --limit N          Page size, from 1 to 100
  --cursor VALUE     Opaque page cursor returned by the API
  --purpose VALUE    Buyer list purpose: workspace, retained_billing, purchase, or billing
  --query VALUE      Membership query
  --status VALUE     Membership status filter
  --roles JSON       Role references, for example [{"source":"app","key":"support.viewer"}]
  --all               Follow opaque cursors (bounded to 20 pages)
  --format FORMAT    json (default) or human
  --no-browser       Print the OAuth URL instead of opening a browser
  --yes               Confirm a mutating operation
  --help             Show this help
`;
var customerWorkspaceCommandAliases = new Map([
  ["app-workspace-members list", ["app-workspaces", "members-list"]],
  ["app-workspace-members invitations", ["app-workspaces", "invitations-list"]],
  ["app-workspace-members invite", ["app-workspaces", "invite"]],
  ["app-workspace-members roles", ["app-workspaces", "roles-list"]],
  ["app-workspace-members seats", ["app-workspaces", "seats"]],
  [
    "app-workspace-invitations preview",
    ["app-workspaces", "invitation-preview"]
  ],
  ["app-workspace-invitations accept", ["app-workspaces", "invitation-accept"]],
  [
    "app-workspace-invitations decline",
    ["app-workspaces", "invitation-decline"]
  ]
]);
function parseArgs(argv) {
  const command = [];
  const options = new Map;
  for (let index = 0;index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg)
      continue;
    if (arg === "--help" || arg === "-h") {
      options.set("help", "true");
      continue;
    }
    if (arg.startsWith("--")) {
      const key2 = arg.slice(2);
      if (options.has(key2))
        throw new Error(`Duplicate option --${key2}`);
      if (key2 === "yes" || key2 === "json" || key2 === "human" || key2 === "all" || key2 === "no-browser" || key2 === "include-writes") {
        options.set(key2, "true");
        continue;
      }
      const value = argv[index + 1];
      if (!value || value.startsWith("--"))
        throw new Error(`Missing value for --${key2}`);
      options.set(key2, value);
      index += 1;
      continue;
    }
    command.push(arg);
  }
  return { command, options };
}
function requiredOption(options, name2) {
  const value = options.get(name2);
  if (!value)
    throw new Error(`Missing required option --${name2}`);
  return value;
}
function pageOption(options) {
  const raw = options.get("limit");
  if (raw === undefined)
    return;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 100)
    throw new Error("--limit must be an integer from 1 through 100");
  return value;
}
function integerOption(options, name2) {
  const value = Number(requiredOption(options, name2));
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`--${name2} must be a non-negative integer`);
  return value;
}
function occurrenceOption(options) {
  if (!options.has("occurrence"))
    return;
  const value = integerOption(options, "occurrence");
  if (value > 2147483647)
    throw new Error("--occurrence must be no greater than 2147483647");
  return value;
}
function cadenceOccurrence(interval, occurrence) {
  return Number(normalizeBillingOccurrence2({ interval, occurrence }));
}
var workspaceScopes = [
  "app:read",
  "app:create",
  "app:write",
  "policy:read",
  "policy:write",
  "policy:activate",
  "endpoint:write",
  "oidc-profile:write",
  "credential:write"
];
function workspaceScopeOption(options) {
  const values = requiredOption(options, "scopes").split(",").map((value) => value.trim()).filter(Boolean);
  if (values.length === 0 || values.some((value) => !workspaceScopes.includes(value)))
    throw new Error("--scopes must contain supported comma-separated workspace scopes");
  return [...new Set(values)];
}
function workspaceRestrictions(options) {
  const environment = options.get("environment") ?? "test";
  if (environment !== "test" && environment !== "production")
    throw new Error("--environment must be test or production");
  return {
    appIds: options.get("app") ? [requiredOption(options, "app")] : [],
    environments: [environment]
  };
}
async function retainIssuedWorkspaceSecret(value) {
  if (!value || typeof value !== "object")
    return value;
  const record2 = value;
  if (typeof record2.secret !== "string" || !record2.secret)
    return value;
  const credential = record2.credential;
  const id2 = credential && typeof credential === "object" && typeof credential.id === "string" ? credential.id : undefined;
  if (!id2)
    throw new Error("Credential response omitted its id; refusing to store secret.");
  await writeSecret(`workspace-key-${id2}`, record2.secret);
  return { ...record2, secretStored: true };
}
function idempotencyKey(options) {
  return options.get("idempotency-key") ?? crypto.randomUUID();
}
function requireConfirmation(options) {
  if (options.get("yes") !== "true")
    throw new Error("This operation changes data. Re-run with --yes to confirm.");
}
function formatOption(options) {
  const value = options.get("format") ?? (options.has("human") ? "human" : "json");
  if (value !== "json" && value !== "human")
    throw new Error("--format must be json or human");
  return value;
}
function parseJsonObject(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("--arguments must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("--arguments must be a JSON object");
  return Object.fromEntries(Object.entries(parsed));
}
function parseReversalAllocations(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("--allocations must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 100)
    throw new Error("--allocations must be an array with 1 through 100 items");
  const ids = new Set;
  return parsed.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error(`--allocations[${index}] must be an object`);
    const record2 = item;
    const keys = Object.keys(record2);
    const kind = record2.kind;
    if (kind !== "credit_lot" && kind !== "feature_entitlement")
      throw new Error(`--allocations[${index}].kind must be credit_lot or feature_entitlement`);
    const idKey = kind === "credit_lot" ? "lotId" : "entitlementId";
    if (keys.some((key2) => key2 !== "kind" && key2 !== idKey && key2 !== "units"))
      throw new Error(`--allocations[${index}] contains unknown keys`);
    if (typeof record2[idKey] !== "string" || !record2[idKey])
      throw new Error(`--allocations[${index}].${idKey} is required`);
    const sourceId = record2[idKey];
    if (ids.has(sourceId))
      throw new Error(`--allocations contains duplicate source id ${sourceId}`);
    ids.add(sourceId);
    if (typeof record2.units !== "number" || !Number.isSafeInteger(record2.units) || record2.units < 1)
      throw new Error(`--allocations[${index}].units must be a positive integer`);
    return kind === "credit_lot" ? { kind, lotId: sourceId, units: record2.units } : { kind, entitlementId: sourceId, units: record2.units };
  });
}
async function parseJsonInput(options, name2, fileName = `${name2}-file`) {
  const inline = options.get(name2);
  const file = options.get(fileName);
  if (inline !== undefined && file !== undefined)
    throw new Error(`Use only --${name2} or --${fileName}`);
  const filePath = file ?? (inline?.startsWith("@") ? inline.slice(1) : undefined);
  const source = filePath ? await Bun.file(filePath).text().catch(() => {
    throw new Error(`--${fileName} must name a readable JSON file`);
  }) : inline;
  if (source === undefined)
    throw new Error(`Missing required option --${name2} or --${fileName}`);
  try {
    return JSON.parse(source);
  } catch {
    throw new Error(`--${name2} must be valid JSON`);
  }
}
async function addonBenefits(options) {
  const parsed = await parseJsonInput(options, "benefits");
  if (!Array.isArray(parsed) || parsed.length === 0)
    throw new Error("--benefits must be a non-empty JSON array");
  const benefits = [];
  for (const [index, item] of parsed.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error(`--benefits[${index}] must be an object`);
    const record2 = Object.fromEntries(Object.entries(item));
    if (record2.kind === "feature") {
      if (typeof record2.featureKey !== "string" || !record2.featureKey || typeof record2.value !== "boolean" && typeof record2.value !== "string" && !(typeof record2.value === "number" && Number.isFinite(record2.value)))
        throw new Error(`--benefits[${index}] feature requires featureKey and a boolean, number, or string value`);
      benefits.push({
        kind: "feature",
        featureKey: record2.featureKey,
        value: record2.value
      });
      continue;
    }
    if (record2.kind !== "credits" || typeof record2.meterKey !== "string" || !record2.meterKey || typeof record2.unit !== "string" || !record2.unit || typeof record2.units !== "number" || !Number.isSafeInteger(record2.units) || record2.units <= 0)
      throw new Error(`--benefits[${index}] credits requires meterKey, unit, and positive integer units`);
    benefits.push({
      kind: "credits",
      meterKey: record2.meterKey,
      unit: record2.unit,
      units: record2.units
    });
  }
  return benefits;
}
async function addonExpiry(options) {
  const parsed = await parseJsonInput(options, "expiry");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("--expiry must be a JSON object");
  const record2 = Object.fromEntries(Object.entries(parsed));
  if (record2.kind === "none" || record2.kind === "period")
    return { kind: record2.kind };
  if (record2.kind === "duration_days" && typeof record2.days === "number" && Number.isSafeInteger(record2.days) && record2.days > 0)
    return { kind: "duration_days", days: record2.days };
  throw new Error("--expiry must be {kind:none|period} or {kind:duration_days,days:N}");
}
async function addonEligibility(options) {
  const parsed = await parseJsonInput(options, "eligibility");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("--eligibility must be a JSON object");
  const record2 = Object.fromEntries(Object.entries(parsed));
  if (record2.kind === "any_plan")
    return { kind: "any_plan" };
  if (record2.kind === "specified_plans" && Array.isArray(record2.planRevisionIds) && record2.planRevisionIds.length > 0 && record2.planRevisionIds.every((id2) => typeof id2 === "string" && id2.length > 0))
    return { kind: "specified_plans", planRevisionIds: record2.planRevisionIds };
  throw new Error("--eligibility must be {kind:any_plan} or {kind:specified_plans,planRevisionIds:[...]}");
}
function positiveIntegerOption(options, name2) {
  const value = integerOption(options, name2);
  if (value < 1)
    throw new Error(`--${name2} must be a positive integer`);
  return value;
}
function parseFeatureValues(value) {
  const parsed = parseJsonObject(value);
  for (const [key2, item] of Object.entries(parsed)) {
    if (typeof item !== "boolean" && typeof item !== "string" && !(typeof item === "number" && Number.isFinite(item)))
      throw new Error(`--features value for ${key2} must be boolean, number, or string`);
  }
  return parsed;
}
function parseIncludedMeters(value) {
  const parsed = parseJsonObject(value);
  for (const [key2, item] of Object.entries(parsed)) {
    if (item !== null && (typeof item !== "number" || !Number.isSafeInteger(item) || item < 0))
      throw new Error(`--included-meters value for ${key2} must be a non-negative integer or null`);
  }
  return parsed;
}
function parseFeatureTypes(value) {
  const parsed = parseJsonObject(value);
  const result = {};
  for (const [key2, item] of Object.entries(parsed)) {
    if (item !== "boolean" && item !== "number" && item !== "string")
      throw new Error(`--feature-types value for ${key2} must be boolean, number, or string`);
    result[key2] = item;
  }
  return result;
}
function parseAllowances(value) {
  const parsed = parseJsonObject(value);
  const result = {};
  for (const [key2, item] of Object.entries(parsed)) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error(`--meter-allowances value for ${key2} must be {"kind":"finite","units":N} or {"kind":"unlimited"}`);
    const record2 = Object.fromEntries(Object.entries(item));
    if (record2.kind === "unlimited") {
      if (Object.keys(record2).some((name2) => name2 !== "kind"))
        throw new Error(`--meter-allowances value for ${key2} is invalid`);
      result[key2] = { kind: "unlimited" };
      continue;
    }
    if (record2.kind !== "finite" || typeof record2.units !== "number" || !Number.isSafeInteger(record2.units) || record2.units < 0 || Object.keys(record2).some((name2) => name2 !== "kind" && name2 !== "units"))
      throw new Error(`--meter-allowances value for ${key2} must be {"kind":"finite","units":N} or {"kind":"unlimited"}`);
    result[key2] = { kind: "finite", units: record2.units };
  }
  return result;
}
function parseSeatAllowance(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("--seat-allowance must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error('--seat-allowance must be {"kind":"finite","units":N} or {"kind":"unlimited"}');
  const record2 = Object.fromEntries(Object.entries(parsed));
  if (record2.kind === "unlimited" && Object.keys(record2).length === 1)
    return { kind: "unlimited" };
  if (record2.kind === "finite" && typeof record2.units === "number" && Number.isSafeInteger(record2.units) && record2.units >= 1 && Object.keys(record2).every((name2) => name2 === "kind" || name2 === "units"))
    return { kind: "finite", units: record2.units };
  throw new Error('--seat-allowance must be {"kind":"finite","units":N} or {"kind":"unlimited"}');
}
function parseSettings(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("--settings must be valid JSON");
  }
  if (!Array.isArray(parsed))
    throw new Error("--settings must be a JSON array");
  const settings = [];
  for (const [index, item] of parsed.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error(`--settings[${index}] must be an object`);
    const record2 = Object.fromEntries(Object.entries(item));
    const key2 = record2.key;
    const valueItem = record2.value;
    if (typeof key2 !== "string" || !key2 || typeof valueItem !== "boolean" && typeof valueItem !== "string" && !(typeof valueItem === "number" && Number.isFinite(valueItem)) || record2.ceiling !== undefined && (typeof record2.ceiling !== "number" || !Number.isFinite(record2.ceiling)) || Object.keys(record2).some((name2) => !["key", "value", "ceiling"].includes(name2)))
      throw new Error(`--settings[${index}] must contain key, value, and optional ceiling`);
    settings.push({
      key: key2,
      value: valueItem,
      ...record2.ceiling === undefined ? {} : { ceiling: record2.ceiling }
    });
  }
  return settings;
}
function parsePeriodicAllowances(value) {
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("--periodic-allowances must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length > 100)
    throw new Error("--periodic-allowances must be a JSON array with at most 100 terms");
  const terms = [];
  const seen = new Set;
  for (const [index, item] of parsed.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error(`--periodic-allowances[${index}] must be an object`);
    const record2 = Object.fromEntries(Object.entries(item));
    const complimentary = record2.kind === "complimentary_calendar_period";
    const allowed = complimentary ? ["cadence", "kind", "meterKey", "unit", "units"] : ["kind", "meterKey", "unit", "units"];
    if (Object.keys(record2).some((key2) => !allowed.includes(key2)) || record2.kind !== "paid_subscription_period" && !complimentary || typeof record2.meterKey !== "string" || typeof record2.unit !== "string" || typeof record2.units !== "number" || !Number.isSafeInteger(record2.units) || record2.units < 1 || complimentary && record2.cadence !== "month" && record2.cadence !== "year")
      throw new Error(`--periodic-allowances[${index}] is invalid`);
    const identity = `${record2.kind}:${record2.meterKey}:${record2.unit}`;
    if (seen.has(identity))
      throw new Error(`--periodic-allowances[${index}] duplicates an earlier term`);
    seen.add(identity);
    terms.push(complimentary ? {
      kind: "complimentary_calendar_period",
      meterKey: record2.meterKey,
      unit: record2.unit,
      units: record2.units,
      cadence: record2.cadence === "year" ? "year" : "month"
    } : {
      kind: "paid_subscription_period",
      meterKey: record2.meterKey,
      unit: record2.unit,
      units: record2.units
    });
  }
  return terms;
}
function parseBooleanOption(options, name2) {
  const value = options.get(name2);
  if (value === undefined)
    return;
  if (value === "true")
    return true;
  if (value === "false")
    return false;
  throw new Error(`--${name2} must be true or false`);
}
function parseWorkspaceAccessRequest(options) {
  const request = {
    actionKey: requiredOption(options, "action")
  };
  if (options.has("feature"))
    request.featureKey = requiredOption(options, "feature");
  if (options.has("meter"))
    request.meterKey = requiredOption(options, "meter");
  if (options.has("requested-units"))
    request.requestedUnits = integerOption(options, "requested-units");
  if (options.has("expected-revision")) {
    let expectedRevision;
    try {
      expectedRevision = JSON.parse(requiredOption(options, "expected-revision"));
    } catch {
      throw new Error("--expected-revision must be a JSON object with positive membership, role, entitlement, and configuration integers");
    }
    if (!expectedRevision || typeof expectedRevision !== "object" || Array.isArray(expectedRevision))
      throw new Error("--expected-revision must be a JSON object with positive membership, role, entitlement, and configuration integers");
    request.expectedRevision = Object.fromEntries(Object.entries(expectedRevision));
  }
  const decoded = decodeWorkspaceAccessRequest(request);
  if (!decoded.ok)
    throw new Error("--expected-revision must be a JSON object with positive membership, role, entitlement, and configuration integers");
  if (decoded.value.requestedUnits !== undefined && decoded.value.meterKey === undefined)
    throw new Error("--requested-units requires --meter");
  return decoded.value;
}
async function allPages(firstCursor, limit, fetchPage) {
  let page2 = await fetchPage(firstCursor, limit);
  const items = { ...page2 };
  const key2 = Object.keys(items).find((name2) => Array.isArray(items[name2]));
  if (!key2)
    return page2;
  const combined = [...items[key2]];
  for (let count = 1;page2.nextCursor && count < 20; count += 1) {
    page2 = await fetchPage(page2.nextCursor, limit);
    combined.push(...page2[key2]);
  }
  if (page2.nextCursor)
    throw new Error("Pagination stopped after 20 pages; use --cursor to continue safely.");
  return { ...page2, [key2]: combined };
}
async function allContextChoices(firstCursor, limit, fetchPage) {
  let page2 = await fetchPage(firstCursor, limit);
  const items = [...page2.data.items];
  for (let count = 1;page2.data.nextCursor && count < 20; count += 1) {
    page2 = await fetchPage(page2.data.nextCursor, limit);
    items.push(...page2.data.items);
  }
  if (page2.data.nextCursor)
    throw new Error("Pagination stopped after 20 pages; use --cursor to continue safely.");
  return { ...page2, data: { ...page2.data, items, nextCursor: null } };
}
function humanResult(value) {
  if (value === null || typeof value !== "object")
    return String(value);
  if (Array.isArray(value))
    return value.map((item) => JSON.stringify(item)).join(`
`);
  return Object.entries(value).map(([key2, item]) => `${key2}: ${typeof item === "string" ? item : JSON.stringify(item)}`).join(`
`);
}
function baseUrl(options, env) {
  const value = options.get("base-url") ?? env.AUTHLESS_API_URL ?? "https://api.authle.ss";
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("--base-url must be a valid API origin");
  }
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1" && url.hostname !== "[::1]")
    throw new Error("--base-url must use HTTPS outside localhost");
  if (url.username || url.password || url.search || url.hash)
    throw new Error("--base-url must be an origin without credentials, query, or fragment");
  if (url.pathname !== "/")
    throw new Error("--base-url must not include a path");
  return url.toString().replace(/\/$/u, "");
}
function client(options, env, fetcher = fetch) {
  const sessionToken = env.AUTHLESS_SESSION_TOKEN?.trim() || undefined;
  const appCredentialToken = env.AUTHLESS_APP_CREDENTIAL?.trim() || undefined;
  const workspaceServiceCredentialToken = env.AUTHLESS_WORKSPACE_KEY?.trim() || undefined;
  const configured = [
    sessionToken,
    appCredentialToken,
    workspaceServiceCredentialToken
  ].filter(Boolean);
  if (configured.length !== 1)
    throw new Error("Set exactly one of AUTHLESS_SESSION_TOKEN, AUTHLESS_APP_CREDENTIAL, or AUTHLESS_WORKSPACE_KEY");
  const common = { baseUrl: baseUrl(options, env), fetch: fetcher };
  return sessionToken ? createAuthlessServerClient({ ...common, sessionToken }) : appCredentialToken ? createAuthlessServerClient({
    ...common,
    appCredentialToken: appCredentialToken ?? ""
  }) : createAuthlessServerClient({
    ...common,
    workspaceServiceCredentialToken: workspaceServiceCredentialToken ?? ""
  });
}
function correlationId() {
  return crypto.randomUUID();
}
function sessionOnly(env) {
  if (env.AUTHLESS_SESSION_TOKEN?.trim() && !env.AUTHLESS_APP_CREDENTIAL?.trim())
    return;
  throw new Error("This command requires AUTHLESS_SESSION_TOKEN. App credentials cannot access personal profile commerce or Authless workspace billing.");
}
function merchantCountry(options) {
  const country = requiredOption(options, "country").toUpperCase();
  if (!/^[A-Z]{2}$/u.test(country))
    throw new Error("--country must be an ISO 3166-1 alpha-2 code");
  return country;
}
function membershipStatus(value) {
  if (value === undefined)
    return;
  if (value !== "active" && value !== "deleted" && value !== "invited" && value !== "pending_approval" && value !== "pending_consent" && value !== "suspended" && value !== "revoked")
    throw new Error("--status is not a supported membership status");
  return value;
}
function roleReferences(options) {
  let roles;
  try {
    roles = JSON.parse(requiredOption(options, "roles"));
  } catch {
    throw new Error("--roles must be valid JSON");
  }
  if (!Array.isArray(roles))
    throw new Error("--roles must be a JSON array");
  return roles.map((role, index) => {
    if (!role || typeof role !== "object" || Array.isArray(role))
      throw new Error(`--roles[${index}] must be an object`);
    const record2 = Object.fromEntries(Object.entries(role));
    const source = record2.source;
    const key2 = record2.key;
    if (source !== "app" && source !== "workspace" || typeof key2 !== "string" || !key2)
      throw new Error(`--roles[${index}] must contain source app|workspace and key`);
    return { source, key: key2 };
  });
}
function environmentOption(options) {
  const environment = requiredOption(options, "environment");
  if (environment !== "test" && environment !== "production")
    throw new Error("--environment must be test or production");
  return environment;
}
function commerceListPurpose(options) {
  const purpose = options.get("purpose");
  if (purpose === undefined)
    return;
  if (purpose !== "workspace" && purpose !== "retained_billing")
    throw new Error("--purpose must be workspace or retained_billing");
  return purpose;
}
function commercePayerKind(options) {
  const payerKind = options.get("payer-kind");
  if (payerKind === undefined)
    return;
  if (payerKind !== "personal" && payerKind !== "workspace")
    throw new Error("--payer-kind must be personal or workspace");
  return payerKind;
}
function commerceListFiltersForCli(options, correlationId2) {
  const purpose = commerceListPurpose(options);
  const appId = options.get("app");
  const environment = options.get("environment");
  const payerCustomerId = options.get("payer-customer-id");
  if (purpose === "retained_billing") {
    if (!appId || !environment)
      throw new Error("--purpose retained_billing requires --app and --environment");
    if (!payerCustomerId)
      throw new Error("--purpose retained_billing requires --payer-customer-id");
  }
  return {
    appId,
    correlationId: correlationId2,
    customerWorkspaceId: options.get("customer-workspace"),
    environment,
    payerCustomerId,
    payerKind: commercePayerKind(options),
    purpose
  };
}
function buyerCommerceContext(options) {
  const names = [
    "workspace",
    "app",
    "environment-id",
    "customer-workspace",
    "payer-kind",
    "payer-customer-id",
    "customer-kind"
  ];
  const present = names.filter((name2) => options.has(name2));
  if (present.length === 0)
    return;
  const workspaceId = requiredOption(options, "workspace");
  const appId = requiredOption(options, "app");
  const environmentId = requiredOption(options, "environment-id");
  const customerWorkspaceId = requiredOption(options, "customer-workspace");
  const payerKind = requiredOption(options, "payer-kind");
  if (payerKind !== "personal" && payerKind !== "workspace")
    throw new Error("--payer-kind must be personal or workspace");
  const payerCustomerId = options.get("payer-customer-id");
  if (payerKind === "workspace" && !payerCustomerId)
    throw new Error("--payer-customer-id is required for workspace payer");
  const customerKind = options.get("customer-kind");
  if (customerKind !== undefined && customerKind !== "individual" && customerKind !== "organization")
    throw new Error("--customer-kind must be individual or organization");
  return {
    target: {
      scope: { workspaceId, appId, environmentId },
      customerWorkspaceId
    },
    payer: payerKind === "personal" ? payerCustomerId === undefined ? { kind: "personal" } : { kind: "personal", customerId: payerCustomerId } : {
      kind: "workspace",
      customerWorkspaceId,
      customerId: requiredOption(options, "payer-customer-id"),
      ...customerKind === undefined ? {} : { customerKind }
    }
  };
}
function requiredBuyerCommerceContext(options) {
  const context = buyerCommerceContext(options);
  if (!context)
    throw new Error("This operation requires explicit buyer commerce context flags");
  return context;
}
function invitationToken(env) {
  const token = env.AUTHLESS_APP_WORKSPACE_INVITATION_TOKEN?.trim();
  if (!token)
    throw new Error("Set AUTHLESS_APP_WORKSPACE_INVITATION_TOKEN in the environment");
  return token;
}
function memberPath(options, env, requestId) {
  const reference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
  if (reference)
    return {
      appId: requiredOption(options, "app"),
      correlationId: requestId,
      customerWorkspaceId: requiredOption(options, "customer-workspace"),
      environment: environmentOption(options),
      sessionReference: reference,
      workspaceId: requiredOption(options, "workspace")
    };
  sessionOnly(env);
  return {
    connectionId: requiredOption(options, "connection"),
    correlationId: requestId,
    customerWorkspaceId: requiredOption(options, "customer-workspace")
  };
}
function validateCommand(parsed) {
  if (parsed.command.length !== 2)
    throw new Error("Use --help to see a command and action");
  const key2 = parsed.command.join(" ");
  const buyerContextOptions = [
    "app",
    "base-url",
    "customer-kind",
    "customer-workspace",
    "environment-id",
    "idempotency-key",
    "payer-customer-id",
    "payer-kind",
    "workspace"
  ];
  const allowed = new Map([
    ["workspaces list", ["all", "base-url", "cursor", "limit"]],
    ["workspaces get", ["base-url", "workspace"]],
    ["workspaces create", ["base-url", "name", "yes", "idempotency-key"]],
    [
      "app-workspaces list",
      [
        "all",
        "base-url",
        "connection",
        "cursor",
        "limit",
        "environment-id",
        "app",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces create",
      [
        "base-url",
        "connection",
        "environment-id",
        "name",
        "policy-revision",
        "idempotency-key",
        "yes",
        "app",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces get",
      [
        "base-url",
        "connection",
        "customer-workspace",
        "app",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces rename",
      [
        "base-url",
        "connection",
        "customer-workspace",
        "idempotency-key",
        "name",
        "version",
        "yes",
        "app",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces configuration-get",
      [
        "base-url",
        "connection",
        "customer-workspace",
        "app",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces configuration-update",
      [
        "base-url",
        "connection",
        "customer-workspace",
        "overrides",
        "version",
        "policy-revision",
        "idempotency-key",
        "yes",
        "app",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces policy-get",
      ["base-url", "workspace", "app", "environment"]
    ],
    [
      "app-workspaces policy-save",
      [
        "base-url",
        "workspace",
        "app",
        "environment",
        "policy",
        "version",
        "idempotency-key",
        "yes"
      ]
    ],
    [
      "app-workspaces policy-publish",
      [
        "base-url",
        "workspace",
        "app",
        "environment",
        "version",
        "idempotency-key",
        "yes"
      ]
    ],
    [
      "app-workspaces members-list",
      [
        "all",
        "app",
        "base-url",
        "connection",
        "cursor",
        "customer-workspace",
        "limit",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces invitations-list",
      [
        "all",
        "app",
        "base-url",
        "connection",
        "cursor",
        "customer-workspace",
        "limit",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces invite",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "email",
        "expires-at",
        "expected-policy-revision",
        "idempotency-key",
        "locale",
        "roles",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    [
      "app-workspaces invitation-revoke",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-invitation-version",
        "idempotency-key",
        "invitation",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    [
      "app-workspaces invitation-resend",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-invitation-version",
        "idempotency-key",
        "invitation",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    [
      "app-workspaces invitation-retry",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "delivery-attempt",
        "expected-invitation-version",
        "idempotency-key",
        "invitation",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    ...["member-suspend", "member-resume", "member-remove"].map((key3) => [
      `app-workspaces ${key3}`,
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-policy-revision",
        "expected-version",
        "idempotency-key",
        "membership",
        "workspace",
        "environment",
        "yes"
      ]
    ]),
    [
      "app-workspaces member-leave",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-version",
        "idempotency-key",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    [
      "app-workspaces ownership-transfer",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-target-membership-version",
        "expected-version",
        "idempotency-key",
        "membership",
        "target-membership",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    [
      "app-workspaces seats",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces seat-limit",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-policy-revision",
        "expected-version",
        "idempotency-key",
        "limit",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    [
      "app-workspaces roles-list",
      [
        "all",
        "app",
        "base-url",
        "connection",
        "cursor",
        "customer-workspace",
        "limit",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces roles-create",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "actions",
        "expected-policy-revision",
        "expected-version",
        "idempotency-key",
        "key",
        "label",
        "workspace",
        "environment",
        "yes"
      ]
    ],
    ...["roles-update", "roles-deprecate"].map((key3) => [
      `app-workspaces ${key3}`,
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "actions",
        "expected-policy-revision",
        "expected-version",
        "expected-workspace-version",
        "idempotency-key",
        "key",
        "label",
        "workspace",
        "environment",
        "yes"
      ]
    ]),
    ...["roles-assign", "roles-remove"].map((key3) => [
      `app-workspaces ${key3}`,
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-policy-revision",
        "expected-version",
        "idempotency-key",
        "membership",
        "roles",
        "workspace",
        "environment",
        "yes"
      ]
    ]),
    [
      "app-workspaces permission-evaluate",
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "action",
        "workspace",
        "environment"
      ]
    ],
    [
      "app-workspaces access-evaluate",
      [
        "action",
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "environment",
        "expected-revision",
        "feature",
        "meter",
        "requested-units",
        "workspace"
      ]
    ],
    ...["invitation-preview", "invitation-accept", "invitation-decline"].map((key3) => [
      `app-workspaces ${key3}`,
      [
        "app",
        "base-url",
        "connection",
        "customer-workspace",
        "expected-invitation-version",
        "idempotency-key",
        "invitation",
        "workspace",
        "environment",
        "yes"
      ]
    ]),
    ["apps list", ["all", "base-url", "cursor", "limit", "workspace"]],
    [
      "apps create",
      [
        "base-url",
        "workspace",
        "name",
        "description",
        "owner-email",
        "yes",
        "idempotency-key"
      ]
    ],
    ["apps environment", ["app", "base-url", "environment", "workspace"]],
    ["commerce view", ["app", "base-url", "environment", "workspace"]],
    ["commerce environment", ["app", "base-url", "environment", "workspace"]],
    ["commerce catalog", ["app", "base-url", "environment"]],
    [
      "commerce catalog-create",
      [
        "app",
        "base-url",
        "currency",
        "environment",
        "idempotency-key",
        "name",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce entitlements",
      ["app", "base-url", "customer-ref", "environment", "workspace"]
    ],
    ["commerce plans", ["app", "base-url", "environment", "workspace"]],
    [
      "commerce plan-update",
      [
        "app",
        "base-url",
        "amount-micros",
        "currency",
        "description",
        "environment",
        "expected-revision",
        "feature-types",
        "features",
        "included-meters",
        "interval",
        "occurrence",
        "key",
        "meter-allowances",
        "name",
        "periodic-allowances",
        "plan",
        "seat-allowance",
        "settings",
        "trial-days",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce plan-retire",
      [
        "app",
        "base-url",
        "environment",
        "expected-revision",
        "idempotency-key",
        "plan",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce plan-create",
      [
        "add-ons",
        "app",
        "base-url",
        "currency",
        "description",
        "environment",
        "features",
        "feature-types",
        "included-meters",
        "idempotency-key",
        "interval",
        "occurrence",
        "key",
        "name",
        "periodic-allowances",
        "amount-micros",
        "trial-days",
        "meter-allowances",
        "seat-allowance",
        "settings",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce feature-create",
      [
        "app",
        "base-url",
        "description",
        "environment",
        "idempotency-key",
        "key",
        "name",
        "metered",
        "value-kind",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce addon-create",
      [
        "app",
        "base-url",
        "currency",
        "description",
        "entitlement-duration",
        "environment",
        "features",
        "idempotency-key",
        "interval",
        "occurrence",
        "key",
        "name",
        "amount-micros",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce meter-create",
      [
        "app",
        "base-url",
        "environment",
        "idempotency-key",
        "key",
        "name",
        "unit",
        "aggregation",
        "workspace",
        "yes"
      ]
    ],
    ...["addon-draft-create", "addon-draft-update", "addon-draft-edit"].map((action) => [
      `commerce ${action}`,
      [
        "addon",
        "amount-micros",
        "app",
        "base-url",
        "benefits",
        "benefits-file",
        "currency",
        "description",
        "eligibility",
        "eligibility-file",
        "environment",
        "expected-revision",
        "expiry",
        "expiry-file",
        "idempotency-key",
        "interval",
        "occurrence",
        "key",
        "name",
        "standalone",
        "workspace",
        "yes"
      ]
    ]),
    ...["addon-publish", "addon-retire"].map((action) => [
      `commerce ${action}`,
      [
        "addon",
        "app",
        "base-url",
        "environment",
        "expected-revision",
        "idempotency-key",
        "workspace",
        "yes"
      ]
    ]),
    [
      "commerce publish",
      [
        "app",
        "base-url",
        "environment",
        "idempotency-key",
        "plan",
        "expected-revision",
        "workspace",
        "yes"
      ]
    ],
    ["commerce accounting", ["app", "base-url", "environment", "workspace"]],
    [
      "commerce settle",
      ["app", "base-url", "environment", "idempotency-key", "workspace", "yes"]
    ],
    [
      "commerce reserves-release",
      ["app", "base-url", "environment", "idempotency-key", "workspace", "yes"]
    ],
    [
      "commerce payout",
      [
        "app",
        "base-url",
        "environment",
        "idempotency-key",
        "settlement",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce usage",
      [
        "app",
        "base-url",
        "customer-ref",
        "environment",
        "idempotency-key",
        "meter-key",
        "quantity",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce refund",
      [
        "amount-minor",
        "app",
        "base-url",
        "currency",
        "environment",
        "idempotency-key",
        "invoice",
        "payment-id",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce subscriptions",
      [
        "all",
        "app",
        "base-url",
        "cursor",
        "environment",
        "limit",
        "customer-workspace",
        "payer-kind",
        "payer-customer-id",
        "purpose"
      ]
    ],
    [
      "commerce credits",
      [
        "app",
        "base-url",
        "environment",
        "customer-workspace",
        "payer-kind",
        "payer-customer-id",
        "meter-key",
        "unit",
        "cursor",
        "limit"
      ]
    ],
    [
      "commerce credit-pools",
      [
        "app",
        "base-url",
        "environment",
        "customer-workspace",
        "payer-kind",
        "payer-customer-id",
        "cursor",
        "limit"
      ]
    ],
    [
      "commerce invoices",
      [
        "all",
        "app",
        "base-url",
        "cursor",
        "environment",
        "limit",
        "customer-workspace",
        "payer-kind",
        "payer-customer-id",
        "purpose"
      ]
    ],
    [
      "commerce context",
      ["all", "app", "base-url", "cursor", "limit", "environment", "purpose"]
    ],
    [
      "commerce checkout",
      [
        "add-ons",
        "app",
        "base-url",
        "environment",
        "plan",
        "quantity",
        "return-url",
        "terms-digest",
        "idempotency-key",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce addon-order-create",
      [
        "addon-revision",
        "app",
        "base-url",
        "environment",
        "idempotency-key",
        "quantity",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce addon-order",
      [
        "all",
        "app",
        "base-url",
        "customer-workspace",
        "environment",
        "limit",
        "order",
        "payer-customer-id",
        "payer-kind",
        "purpose",
        "workspace",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce addon-order-checkout",
      [
        "app",
        "base-url",
        "environment",
        "idempotency-key",
        "order",
        "return-url",
        "terms-digest",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce addon-order-complete",
      [
        "base-url",
        "checkout",
        "customer-workspace",
        "environment-id",
        "idempotency-key",
        "payer-customer-id",
        "payer-kind",
        "customer-kind",
        "app",
        "order",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce addon-orders",
      [
        "all",
        "app",
        "base-url",
        "customer-workspace",
        "cursor",
        "environment",
        "limit",
        "payer-customer-id",
        "payer-kind",
        "purpose"
      ]
    ],
    [
      "commerce addon-order-cancel",
      [
        "at-period-end",
        "base-url",
        "idempotency-key",
        "order",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce addon-refund",
      [
        "amount-minor",
        "app",
        "base-url",
        "currency",
        "environment",
        "idempotency-key",
        "order",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce plan-purchase-refund",
      [
        "app",
        "amount-minor",
        "base-url",
        "currency",
        "environment",
        "purchase",
        "workspace",
        "yes"
      ]
    ],
    ["commerce reversals", ["app", "base-url", "environment", "workspace"]],
    [
      "commerce reversal-candidates",
      ["app", "base-url", "decision-key", "environment", "workspace"]
    ],
    [
      "commerce reversal-resolve",
      [
        "allocations",
        "app",
        "base-url",
        "decision-key",
        "environment",
        "idempotency-key",
        "workspace",
        "yes"
      ]
    ],
    [
      "commerce quote",
      [
        "add-ons",
        "app",
        "base-url",
        "discount-code",
        "environment",
        "plan",
        "quantity",
        "idempotency-key",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce quote-accept",
      [
        "base-url",
        "idempotency-key",
        "quote",
        "terms-digest",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce change",
      [
        "add-ons",
        "base-url",
        "effective-at",
        "idempotency-key",
        "plan",
        "quantity",
        "subscription",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce cancel",
      [
        "base-url",
        "idempotency-key",
        "retained-customer",
        "subscription",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce resume",
      [
        "base-url",
        "idempotency-key",
        "subscription",
        "yes",
        ...buyerContextOptions
      ]
    ],
    [
      "commerce portal",
      ["app", "base-url", "return-url", ...buyerContextOptions]
    ],
    [
      "commerce checkout-complete",
      ["base-url", "checkout", "idempotency-key", "yes"]
    ],
    [
      "commerce renewal",
      ["app", "base-url", "idempotency-key", "workspace", "yes"]
    ],
    ["billing inspect", ["base-url", "workspace"]],
    [
      "billing change-review",
      [
        "base-url",
        "idempotency-key",
        "period",
        "plan",
        "quantity",
        "workspace",
        "yes"
      ]
    ],
    ["billing change-authorize", ["base-url", "change", "workspace", "yes"]],
    [
      "billing cancellation-review",
      ["base-url", "idempotency-key", "mode", "workspace", "yes"]
    ],
    [
      "billing cancel",
      ["base-url", "confirmation-token", "idempotency-key", "workspace", "yes"]
    ],
    [
      "billing refund",
      [
        "amount-micros",
        "base-url",
        "category",
        "consumed-overage-micros",
        "idempotency-key",
        "invoice",
        "verified-correction",
        "workspace",
        "yes"
      ]
    ],
    [
      "apps update",
      [
        "app",
        "base-url",
        "description",
        "name",
        "owner-email",
        "version",
        "workspace",
        "yes"
      ]
    ],
    ["policy get", ["app", "base-url", "environment", "workspace"]],
    [
      "policy history",
      ["all", "app", "base-url", "cursor", "environment", "limit", "workspace"]
    ],
    [
      "policy revision",
      ["app", "base-url", "environment", "version", "workspace"]
    ],
    [
      "policy save",
      [
        "app",
        "base-url",
        "definition",
        "environment",
        "expected-draft-version",
        "idempotency-key",
        "workspace",
        "yes"
      ]
    ],
    [
      "policy activate",
      [
        "app",
        "base-url",
        "environment",
        "expected-draft-version",
        "idempotency-key",
        "workspace",
        "yes"
      ]
    ],
    [
      "policy restore",
      [
        "app",
        "base-url",
        "environment",
        "expected-draft-version",
        "idempotency-key",
        "version",
        "workspace",
        "yes"
      ]
    ],
    [
      "credentials principal",
      ["base-url", "name", "scopes", "workspace", "app", "environment", "yes"]
    ],
    [
      "credentials issue",
      [
        "base-url",
        "expires-at",
        "idempotency-key",
        "name",
        "principal",
        "scopes",
        "workspace",
        "app",
        "environment",
        "yes"
      ]
    ],
    ["credentials list", ["base-url", "principal", "workspace"]],
    [
      "credentials rotate",
      [
        "base-url",
        "credential",
        "expires-at",
        "expected-version",
        "idempotency-key",
        "overlap-seconds",
        "principal",
        "workspace",
        "yes"
      ]
    ],
    [
      "credentials revoke",
      [
        "base-url",
        "credential",
        "expected-version",
        "principal",
        "workspace",
        "yes"
      ]
    ],
    ["principals list", ["base-url", "workspace"]],
    ["principals get", ["base-url", "principal", "workspace"]],
    [
      "principals status",
      [
        "base-url",
        "expected-version",
        "principal",
        "status",
        "workspace",
        "yes"
      ]
    ],
    [
      "apps update",
      [
        "app",
        "base-url",
        "description",
        "name",
        "owner-email",
        "version",
        "workspace",
        "yes"
      ]
    ],
    ["policy get", ["app", "base-url", "environment", "workspace"]],
    [
      "policy history",
      ["all", "app", "base-url", "cursor", "environment", "limit", "workspace"]
    ],
    [
      "policy revision",
      ["app", "base-url", "environment", "version", "workspace"]
    ],
    [
      "policy save",
      [
        "app",
        "base-url",
        "definition",
        "environment",
        "expected-draft-version",
        "idempotency-key",
        "workspace",
        "yes"
      ]
    ],
    [
      "policy activate",
      [
        "app",
        "base-url",
        "environment",
        "expected-draft-version",
        "idempotency-key",
        "workspace",
        "yes"
      ]
    ],
    [
      "policy restore",
      [
        "app",
        "base-url",
        "environment",
        "expected-draft-version",
        "idempotency-key",
        "version",
        "workspace",
        "yes"
      ]
    ],
    [
      "credentials principal",
      ["base-url", "name", "scopes", "workspace", "app", "environment", "yes"]
    ],
    [
      "credentials issue",
      [
        "base-url",
        "expires-at",
        "idempotency-key",
        "name",
        "principal",
        "scopes",
        "workspace",
        "app",
        "environment",
        "yes"
      ]
    ],
    ["credentials list", ["base-url", "principal", "workspace"]],
    [
      "credentials rotate",
      [
        "base-url",
        "credential",
        "expires-at",
        "expected-version",
        "idempotency-key",
        "overlap-seconds",
        "principal",
        "workspace",
        "yes"
      ]
    ],
    [
      "credentials revoke",
      [
        "base-url",
        "credential",
        "expected-version",
        "principal",
        "workspace",
        "yes"
      ]
    ],
    ["principals list", ["base-url", "workspace"]],
    ["principals get", ["base-url", "principal", "workspace"]],
    [
      "principals status",
      [
        "base-url",
        "expected-version",
        "principal",
        "status",
        "workspace",
        "yes"
      ]
    ],
    [
      "memberships list",
      [
        "all",
        "app",
        "base-url",
        "cursor",
        "limit",
        "query",
        "status",
        "workspace"
      ]
    ],
    ["memberships get", ["app", "base-url", "membership", "workspace"]],
    [
      "memberships invite",
      [
        "app",
        "base-url",
        "customer-reference",
        "email",
        "idempotency-key",
        "yes",
        "workspace"
      ]
    ],
    [
      "memberships status",
      [
        "action",
        "app",
        "base-url",
        "expected-version",
        "idempotency-key",
        "membership",
        "reason",
        "yes",
        "workspace"
      ]
    ],
    ["access get", ["app", "base-url", "membership", "workspace"]],
    [
      "access grant-role",
      [
        "app",
        "base-url",
        "expected-definition-version",
        "idempotency-key",
        "key",
        "membership",
        "source",
        "yes",
        "workspace"
      ]
    ],
    [
      "access grant-entitlement",
      [
        "app",
        "base-url",
        "expires-at",
        "expected-definition-version",
        "idempotency-key",
        "key",
        "membership",
        "source",
        "yes",
        "workspace"
      ]
    ],
    [
      "access revoke-role",
      [
        "app",
        "base-url",
        "expected-grant-version",
        "grant-id",
        "idempotency-key",
        "membership",
        "yes",
        "workspace"
      ]
    ],
    [
      "access revoke-entitlement",
      [
        "app",
        "base-url",
        "expected-grant-version",
        "grant-id",
        "idempotency-key",
        "membership",
        "yes",
        "workspace"
      ]
    ],
    ["audit list", ["all", "base-url", "cursor", "limit", "workspace"]],
    ["merchant show", ["base-url", "workspace"]],
    [
      "merchant save",
      ["base-url", "country", "legal-name", "workspace", "yes"]
    ],
    ["auth status", ["base-url", "format", "human", "json"]],
    [
      "auth login",
      [
        "format",
        "human",
        "json",
        "issuer",
        "no-browser",
        "resource",
        "scope",
        "workspace"
      ]
    ],
    ["auth refresh", ["format", "human", "json", "resource"]],
    ["auth logout", ["format", "human", "json", "resource"]],
    ["mcp initialize", ["base-url", "format", "human", "json", "resource"]],
    [
      "mcp tools",
      ["base-url", "format", "human", "include-writes", "json", "resource"]
    ],
    ["mcp resources", ["base-url", "format", "human", "json", "resource"]],
    ["mcp read", ["base-url", "format", "human", "json", "resource", "uri"]],
    [
      "mcp call",
      ["arguments", "base-url", "format", "human", "json", "resource", "tool"]
    ],
    [
      "mcp preview",
      ["arguments", "base-url", "format", "human", "json", "resource", "tool"]
    ],
    [
      "mcp apply",
      [
        "arguments",
        "base-url",
        "format",
        "human",
        "json",
        "resource",
        "tool",
        "yes"
      ]
    ]
  ]);
  const names = allowed.get(key2);
  if (!names)
    throw new Error(`Unknown command: ${key2}`);
  for (const option of parsed.options.keys()) {
    if (option !== "help" && !names.includes(option) && option !== "format" && option !== "human" && option !== "json")
      throw new Error(`Option --${option} is not valid for ${key2}`);
  }
}
async function openBrowser(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error("Could not open the browser")));
  });
}
function mcpOriginResource(origin, requested) {
  const originUrl = new URL(origin);
  const resourceUrl = new URL(requested ?? `${origin}/mcp`);
  if (resourceUrl.origin !== originUrl.origin || resourceUrl.pathname !== "/mcp")
    throw new Error("MCP resource must be the same origin at /mcp");
  if (resourceUrl.username || resourceUrl.password || resourceUrl.search || resourceUrl.hash)
    throw new Error("MCP resource must not contain credentials, query, or fragment");
  return resourceUrl.toString();
}
function mcpResult(body, id2) {
  if (!body || typeof body !== "object")
    throw new Error("MCP response was not a JSON object");
  const record2 = body;
  if (record2.jsonrpc !== "2.0" || record2.id !== id2)
    throw new Error("MCP response had an invalid JSON-RPC envelope");
  if (record2.error && typeof record2.error === "object") {
    const error = record2.error;
    throw new Error(`MCP error ${String(error.code ?? "unknown")}: ${String(error.message ?? "request failed")}`);
  }
  if (!("result" in record2))
    throw new Error("MCP response did not contain a result");
  const result = record2.result;
  if (result && typeof result === "object" && result.isError === true)
    throw new Error("MCP tool reported an error");
  return record2;
}
function readOnlyTool(tool) {
  if (!tool || typeof tool !== "object")
    return false;
  const record2 = tool;
  const annotations = record2.annotations;
  if (!annotations || typeof annotations !== "object")
    return false;
  return annotations.readOnlyHint === true;
}
var approvedMcpPreviewTools = new Set([
  "authless_app_commerce_mutation_preview",
  "authless_billing_change_preview"
]);
var approvedMcpApplyTools = new Set([
  "authless_app_commerce_mutation_apply",
  "authless_billing_change_apply"
]);
function readOnlyTools(body, includeWrites = false) {
  if (includeWrites)
    return body;
  const result = body.result;
  if (!result || typeof result !== "object")
    return body;
  const tools = result.tools;
  if (!Array.isArray(tools))
    return body;
  return {
    ...body,
    result: {
      ...result,
      tools: tools.filter(readOnlyTool)
    }
  };
}
async function requestMcp(options, env, method, params, dependencies = {}) {
  const origin = baseUrl(options, env);
  const resource = mcpOriginResource(origin, options.get("resource"));
  const store = dependencies.mcpStore ?? oauthStoreForResource(resource);
  let stored = await readOAuth(store);
  if (!stored)
    throw new Error("No stored MCP grant. Run auth login --resource https://api.authle.ss/mcp first.");
  if (stored.resource !== resource)
    throw new Error("Stored MCP grant targets a different resource; sign in again.");
  if (stored.expiresAt <= Date.now())
    stored = await refreshOAuth(stored, dependencies.fetcher ?? fetch, store);
  const request = {
    id: crypto.randomUUID(),
    jsonrpc: "2.0",
    method,
    ...params ? { params } : {}
  };
  const response = await (dependencies.fetcher ?? fetch)(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${stored.accessToken}`,
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25"
    },
    body: JSON.stringify(request),
    redirect: "error",
    signal: AbortSignal.timeout(30000)
  });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(`MCP request failed (${response.status})`);
  return mcpResult(body, request.id);
}
async function requestApprovedMcpMutation(action, options, env, dependencies) {
  const toolName = requiredOption(options, "tool");
  const allowed = action === "preview" ? approvedMcpPreviewTools : approvedMcpApplyTools;
  if (!allowed.has(toolName))
    throw new Error(`--tool must be one of the approved ${action} commerce or billing MCP tools`);
  if (action === "apply")
    requireConfirmation(options);
  const args = parseJsonObject(requiredOption(options, "arguments"));
  if (action === "apply" && (args.confirmed !== true || typeof args.previewId !== "string" || args.previewId.length < 8))
    throw new Error("--arguments for mcp apply must include confirmed: true and a previewId");
  return requestMcp(options, env, "tools/call", { arguments: args, name: toolName }, dependencies);
}
async function optionalOAuth(store) {
  try {
    return await readOAuth(store);
  } catch (error) {
    if (error instanceof Error && error.message.includes("Bun.secrets"))
      return null;
    throw error;
  }
}
async function executeCli(argv, env = process.env, write = (value) => process.stdout.write(`${value}
`), dependencies = {}) {
  const parsed = parseArgs(argv);
  if (parsed.options.has("help") || parsed.command.length === 0) {
    write(help);
    return 0;
  }
  const normalizedCommand = [
    ...customerWorkspaceCommandAliases.get(parsed.command.join(" ")) ?? parsed.command
  ];
  validateCommand({ ...parsed, command: normalizedCommand });
  const [resource, action] = normalizedCommand;
  const outputFormat = formatOption(parsed.options);
  if (resource === "auth") {
    const session2 = Boolean(env.AUTHLESS_SESSION_TOKEN?.trim());
    const app = Boolean(env.AUTHLESS_APP_CREDENTIAL?.trim());
    if (action === "status") {
      if (session2 && app)
        throw new Error("Set exactly one of AUTHLESS_SESSION_TOKEN or AUTHLESS_APP_CREDENTIAL");
      const value = {
        apiUrl: baseUrl(parsed.options, env),
        credential: session2 ? "session" : app ? "app-credential" : "not-configured",
        managementOAuth: await optionalOAuth(dependencies.managementStore) ? "configured" : "native-pkce",
        mcpOAuth: await optionalOAuth(dependencies.mcpStore ?? oauthStoreForResource("https://api.authle.ss/mcp")) ? "configured" : "native-pkce"
      };
      write(outputFormat === "human" ? humanResult(value) : JSON.stringify(value, null, 2));
      return 0;
    }
    if (action === "login") {
      const token = await loginOAuth({
        issuer: parsed.options.get("issuer"),
        resource: parsed.options.get("resource"),
        scope: parsed.options.get("scope"),
        workspaceId: parsed.options.get("workspace"),
        openBrowser: parsed.options.has("no-browser") ? undefined : dependencies.openBrowser ?? openBrowser,
        fetcher: dependencies.fetcher,
        store: (() => {
          const resourceUrl2 = parsed.options.get("resource");
          if (!resourceUrl2)
            return dependencies.managementStore;
          return oauthResourceForUrl(resourceUrl2) === "mcp" ? dependencies.mcpStore ?? oauthStoreForResource(resourceUrl2) : dependencies.managementStore ?? oauthStoreForResource(resourceUrl2);
        })(),
        onAuthorizationUrl: parsed.options.has("no-browser") ? (url) => {
          write(`Open this URL in a browser:
${url}`);
          dependencies.authorizationUrlHandler?.(url);
        } : undefined
      });
      write(outputFormat === "human" ? `Authenticated with ${token.scope}` : JSON.stringify({ authenticated: true, scope: token.scope }, null, 2));
      return 0;
    }
    const resourceUrl = parsed.options.get("resource") ?? "https://api.authle.ss/management";
    const store = parsed.options.get("resource") ? oauthResourceForUrl(resourceUrl) === "mcp" ? dependencies.mcpStore ?? oauthStoreForResource(resourceUrl) : dependencies.managementStore ?? oauthStoreForResource(resourceUrl) : dependencies.managementStore;
    const stored = await readOAuth(store);
    if (!stored)
      throw new Error("No stored OAuth grant. Run auth login first.");
    if (parsed.options.has("resource") && stored.resource !== resourceUrl)
      throw new Error("Stored OAuth grant targets a different resource; sign in again.");
    if (action === "refresh") {
      await refreshOAuth(stored, dependencies.fetcher ?? fetch, store);
      write(outputFormat === "human" ? "OAuth grant refreshed" : JSON.stringify({ refreshed: true }, null, 2));
      return 0;
    }
    await logoutOAuth(stored, dependencies.fetcher ?? fetch, store);
    write(outputFormat === "human" ? "OAuth grant revoked" : JSON.stringify({ loggedOut: true }, null, 2));
    return 0;
  }
  if (resource === "mcp") {
    const result2 = action === "initialize" ? await requestMcp(parsed.options, env, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "authless-cli", version: "0.1.0" }
    }, dependencies) : action === "tools" ? readOnlyTools(await requestMcp(parsed.options, env, "tools/list", undefined, dependencies), parsed.options.has("include-writes")) : action === "resources" ? await requestMcp(parsed.options, env, "resources/list", undefined, dependencies) : action === "read" ? await requestMcp(parsed.options, env, "resources/read", {
      uri: requiredOption(parsed.options, "uri")
    }, dependencies) : action === "preview" ? await requestApprovedMcpMutation("preview", parsed.options, env, dependencies) : action === "apply" ? await requestApprovedMcpMutation("apply", parsed.options, env, dependencies) : await (async () => {
      const toolName = requiredOption(parsed.options, "tool");
      const catalog = await requestMcp(parsed.options, env, "tools/list", undefined, dependencies);
      const tools = catalog.result?.tools;
      const selected = Array.isArray(tools) ? tools.find((tool) => tool && typeof tool === "object" && tool.name === toolName) : undefined;
      if (!readOnlyTool(selected))
        throw new Error("--tool must be annotated read-only by the MCP server");
      return requestMcp(parsed.options, env, "tools/call", {
        name: toolName,
        arguments: parsed.options.has("arguments") ? parseJsonObject(requiredOption(parsed.options, "arguments")) : {}
      }, dependencies);
    })();
    write(outputFormat === "human" ? humanResult(result2) : JSON.stringify(result2, null, 2));
    return 0;
  }
  let storedOAuth = await optionalOAuth(dependencies.managementStore);
  const managementResource = `${baseUrl(parsed.options, env)}/management`;
  if (storedOAuth && storedOAuth.resource !== managementResource)
    throw new Error("Stored management grant targets a different resource; sign in again.");
  if (storedOAuth && storedOAuth.expiresAt <= Date.now() && !env.AUTHLESS_SESSION_TOKEN?.trim() && !env.AUTHLESS_APP_CREDENTIAL?.trim() && !env.AUTHLESS_WORKSPACE_KEY?.trim()) {
    storedOAuth = await refreshOAuth(storedOAuth, dependencies.fetcher ?? fetch, dependencies.managementStore);
  }
  if (storedOAuth?.workspaceId) {
    const selected = parsed.options.get("workspace");
    if (selected && selected !== storedOAuth.workspaceId)
      throw new Error(`Stored OAuth grant is bound to workspace ${storedOAuth.workspaceId}; sign in again for another workspace.`);
    if (!selected)
      parsed.options.set("workspace", storedOAuth.workspaceId);
  }
  const api = storedOAuth && !env.AUTHLESS_SESSION_TOKEN?.trim() && !env.AUTHLESS_APP_CREDENTIAL?.trim() && !env.AUTHLESS_WORKSPACE_KEY?.trim() ? createAuthlessServerClient({
    baseUrl: baseUrl(parsed.options, env),
    managementAccessToken: storedOAuth.accessToken
  }) : client(parsed.options, env, dependencies.fetcher);
  const cursor = parsed.options.get("cursor");
  const limit = pageOption(parsed.options);
  const collect = parsed.options.has("all");
  const requestId = correlationId();
  let result;
  const callMembers = (path, connection, external) => ("connectionId" in path) ? connection(api.appCustomerWorkspaces.members, path) : external(api.appCustomerWorkspaces.appSession.members, path);
  if (resource === "billing") {
    sessionOnly(env);
    const workspaceId = requiredOption(parsed.options, "workspace");
    if (action === "inspect") {
      result = await api.billing.inspect({
        correlationId: requestId,
        workspaceId
      });
    } else if (action === "change-review") {
      requireConfirmation(parsed.options);
      const plan = requiredOption(parsed.options, "plan");
      if (plan !== "launch" && plan !== "growth" && plan !== "scale")
        throw new Error("--plan must be launch, growth, or scale");
      const period = requiredOption(parsed.options, "period");
      if (period !== "monthly")
        throw new Error("--period must be monthly");
      result = await api.billing.reviewChange({
        correlationId: requestId,
        idempotencyKey: idempotencyKey(parsed.options),
        period: "monthly",
        planId: plan === "launch" ? "launch" : plan === "growth" ? "growth" : "scale",
        quantity: parsed.options.has("quantity") ? integerOption(parsed.options, "quantity") : undefined,
        workspaceId
      });
    } else if (action === "change-authorize") {
      requireConfirmation(parsed.options);
      result = await api.billing.authorizeChange({
        changeId: requiredOption(parsed.options, "change"),
        correlationId: requestId,
        workspaceId
      });
    } else if (action === "cancellation-review") {
      requireConfirmation(parsed.options);
      const mode = requiredOption(parsed.options, "mode");
      if (mode !== "period_end" && mode !== "immediate")
        throw new Error("--mode must be period_end or immediate");
      result = await api.billing.reviewCancellation({
        correlationId: requestId,
        idempotencyKey: idempotencyKey(parsed.options),
        mode: mode === "period_end" ? "period_end" : "immediate",
        workspaceId
      });
    } else if (action === "cancel") {
      requireConfirmation(parsed.options);
      result = await api.billing.confirmCancellation({
        confirmationToken: requiredOption(parsed.options, "confirmation-token"),
        correlationId: requestId,
        idempotencyKey: idempotencyKey(parsed.options),
        workspaceId
      });
    } else if (action === "refund") {
      requireConfirmation(parsed.options);
      const category = requiredOption(parsed.options, "category");
      if (category !== "first_purchase_goodwill" && category !== "verified_correction")
        throw new Error("--category must be first_purchase_goodwill or verified_correction");
      result = await api.billing.requestRefund({
        amountMicros: integerOption(parsed.options, "amount-micros"),
        category: category === "first_purchase_goodwill" ? "first_purchase_goodwill" : "verified_correction",
        consumedOverageMicros: integerOption(parsed.options, "consumed-overage-micros"),
        correlationId: requestId,
        idempotencyKey: idempotencyKey(parsed.options),
        invoiceRef: requiredOption(parsed.options, "invoice"),
        verifiedCorrection: parsed.options.get("verified-correction") === "true",
        workspaceId
      });
    } else {
      throw new Error(`Unknown command: ${parsed.command.join(" ")}`);
    }
  } else if (resource === "commerce" && (action === "view" || action === "environment")) {
    const environment = action === "environment" ? requiredOption(parsed.options, "environment") : parsed.options.get("environment");
    if (environment !== undefined && environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    const context = {
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      workspaceId: requiredOption(parsed.options, "workspace")
    };
    result = environment === undefined ? await api.commerce.getAppView(context) : await api.commerce.getAppEnvironmentView({ ...context, environment });
  } else if (resource === "commerce" && action === "catalog") {
    sessionOnly(env);
    const environment = parsed.options.get("environment");
    if (environment !== undefined && environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.listCatalog({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment
    });
  } else if (resource === "commerce" && action === "catalog-create") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.createCatalog({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      defaultCurrency: requiredOption(parsed.options, "currency"),
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      name: requiredOption(parsed.options, "name"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "entitlements") {
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.getEntitlements({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      customerRef: requiredOption(parsed.options, "customer-ref"),
      environment,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "plans") {
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.listPlans({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "plan-create") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    const addOns = parsed.options.get("add-ons")?.split(",").filter(Boolean);
    if (addOns?.length)
      throw new Error("--add-ons is unsupported for plan creation. Create add-ons separately and select them during checkout.");
    const features = parsed.options.has("features") ? parseFeatureValues(requiredOption(parsed.options, "features")) : undefined;
    const featureTypes = parsed.options.has("feature-types") ? parseFeatureTypes(requiredOption(parsed.options, "feature-types")) : undefined;
    const includedMeters = parsed.options.has("included-meters") ? parseIncludedMeters(requiredOption(parsed.options, "included-meters")) : undefined;
    const meterAllowances = parsed.options.has("meter-allowances") ? parseAllowances(requiredOption(parsed.options, "meter-allowances")) : undefined;
    const seatAllowance = parsed.options.has("seat-allowance") ? parseSeatAllowance(requiredOption(parsed.options, "seat-allowance")) : undefined;
    const settings = parsed.options.has("settings") ? parseSettings(requiredOption(parsed.options, "settings")) : undefined;
    const periodicAllowances = parsed.options.has("periodic-allowances") ? parsePeriodicAllowances(requiredOption(parsed.options, "periodic-allowances")) : undefined;
    const trialDays = parsed.options.has("trial-days") ? integerOption(parsed.options, "trial-days") : undefined;
    const occurrence = occurrenceOption(parsed.options);
    const intervalValue = parsed.options.get("interval");
    if (intervalValue === undefined && occurrence === undefined)
      throw new Error("Provide --interval or --occurrence");
    if (intervalValue !== undefined && intervalValue !== "month" && intervalValue !== "year" && intervalValue !== "one_time")
      throw new Error("--interval must be month, year, or one_time");
    if (trialDays !== undefined && trialDays > 365)
      throw new Error("--trial-days must be from 0 through 365");
    result = await api.commerce.createPlan({
      amountMicros: integerOption(parsed.options, "amount-micros"),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      currency: requiredOption(parsed.options, "currency"),
      description: parsed.options.get("description"),
      environment,
      featureTypes,
      features,
      includedMeters,
      idempotencyKey: idempotencyKey(parsed.options),
      occurrence: cadenceOccurrence(intervalValue, occurrence),
      key: requiredOption(parsed.options, "key"),
      name: requiredOption(parsed.options, "name"),
      meterAllowances,
      seatAllowance,
      periodicAllowances,
      settings,
      trialDays,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "feature-create") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.createFeature({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      description: parsed.options.get("description"),
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      key: requiredOption(parsed.options, "key"),
      metered: parseBooleanOption(parsed.options, "metered"),
      name: requiredOption(parsed.options, "name"),
      valueKind: (() => {
        const value = parsed.options.get("value-kind");
        if (value === undefined)
          return;
        if (value !== "boolean" && value !== "number" && value !== "string")
          throw new Error("--value-kind must be boolean, number, or string");
        return value;
      })(),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "addon-create") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    const occurrence = occurrenceOption(parsed.options);
    const intervalValue = parsed.options.get("interval");
    if (intervalValue === undefined && occurrence === undefined)
      throw new Error("Provide --interval or --occurrence");
    if (intervalValue !== undefined && intervalValue !== "month" && intervalValue !== "year" && intervalValue !== "one_time")
      throw new Error("--interval must be month, year, or one_time");
    const entitlementDuration = parsed.options.get("entitlement-duration");
    if (entitlementDuration !== undefined && entitlementDuration !== "period" && entitlementDuration !== "indefinite")
      throw new Error("--entitlement-duration must be period or indefinite");
    const features = parsed.options.has("features") ? parseJsonObject(requiredOption(parsed.options, "features")) : undefined;
    result = await api.commerce.createAddon({
      amountMicros: integerOption(parsed.options, "amount-micros"),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      currency: requiredOption(parsed.options, "currency"),
      description: parsed.options.get("description"),
      entitlementDuration,
      environment,
      features,
      idempotencyKey: idempotencyKey(parsed.options),
      occurrence: cadenceOccurrence(intervalValue, occurrence),
      key: requiredOption(parsed.options, "key"),
      name: requiredOption(parsed.options, "name"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "meter-create") {
    requireConfirmation(parsed.options);
    const environment = environmentOption(parsed.options);
    const aggregation = parsed.options.get("aggregation");
    if (aggregation !== undefined && aggregation !== "sum" && aggregation !== "count" && aggregation !== "last")
      throw new Error("--aggregation must be sum, count, or last");
    result = await api.commerce.createMeter({
      aggregation,
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      key: requiredOption(parsed.options, "key"),
      name: requiredOption(parsed.options, "name"),
      unit: requiredOption(parsed.options, "unit"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && (action === "addon-draft-create" || action === "addon-draft-update" || action === "addon-draft-edit")) {
    requireConfirmation(parsed.options);
    const environment = environmentOption(parsed.options);
    const occurrence = occurrenceOption(parsed.options);
    const interval = parsed.options.get("interval");
    if (interval === undefined && occurrence === undefined)
      throw new Error("Provide --interval or --occurrence");
    if (interval !== undefined && interval !== "month" && interval !== "year" && interval !== "one_time")
      throw new Error("--interval must be month, year, or one_time");
    const standalone = parseBooleanOption(parsed.options, "standalone");
    if (standalone === undefined)
      throw new Error("Missing required option --standalone");
    const body = {
      amountMicros: integerOption(parsed.options, "amount-micros"),
      benefits: await addonBenefits(parsed.options),
      currency: requiredOption(parsed.options, "currency"),
      description: parsed.options.get("description"),
      eligibility: await addonEligibility(parsed.options),
      expiry: await addonExpiry(parsed.options),
      occurrence: cadenceOccurrence(interval, occurrence),
      standalone
    };
    if (action === "addon-draft-create") {
      result = await api.commerce.createAddonDraft({
        ...body,
        appId: requiredOption(parsed.options, "app"),
        correlationId: requestId,
        idempotencyKey: idempotencyKey(parsed.options),
        key: requiredOption(parsed.options, "key"),
        name: requiredOption(parsed.options, "name"),
        workspaceId: requiredOption(parsed.options, "workspace"),
        environment
      });
    } else {
      result = await api.commerce.updateAddonDraft({
        appId: requiredOption(parsed.options, "app"),
        addonId: requiredOption(parsed.options, "addon"),
        body: {
          ...body,
          ...parsed.options.has("key") ? { key: requiredOption(parsed.options, "key") } : {},
          ...parsed.options.has("name") ? { name: requiredOption(parsed.options, "name") } : {}
        },
        correlationId: requestId,
        environment,
        expectedRevision: positiveIntegerOption(parsed.options, "expected-revision"),
        idempotencyKey: idempotencyKey(parsed.options),
        workspaceId: requiredOption(parsed.options, "workspace")
      });
    }
  } else if (resource === "commerce" && (action === "addon-publish" || action === "addon-retire")) {
    requireConfirmation(parsed.options);
    const input = {
      addonId: requiredOption(parsed.options, "addon"),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment: environmentOption(parsed.options),
      expectedRevision: positiveIntegerOption(parsed.options, "expected-revision"),
      idempotencyKey: idempotencyKey(parsed.options),
      workspaceId: requiredOption(parsed.options, "workspace")
    };
    result = action === "addon-publish" ? await api.commerce.publishAddonRevision(input) : await api.commerce.retireAddonRevision(input);
  } else if (resource === "commerce" && action === "publish") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.publishPlan({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      expectedRevision: parsed.options.has("expected-revision") ? integerOption(parsed.options, "expected-revision") : undefined,
      idempotencyKey: idempotencyKey(parsed.options),
      planId: requiredOption(parsed.options, "plan"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "plan-update") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    const features = parsed.options.has("features") ? parseFeatureValues(requiredOption(parsed.options, "features")) : undefined;
    const featureTypes = parsed.options.has("feature-types") ? parseFeatureTypes(requiredOption(parsed.options, "feature-types")) : undefined;
    const includedMeters = parsed.options.has("included-meters") ? parseIncludedMeters(requiredOption(parsed.options, "included-meters")) : undefined;
    const meterAllowances = parsed.options.has("meter-allowances") ? parseAllowances(requiredOption(parsed.options, "meter-allowances")) : undefined;
    const seatAllowance = parsed.options.has("seat-allowance") ? parseSeatAllowance(requiredOption(parsed.options, "seat-allowance")) : undefined;
    const settings = parsed.options.has("settings") ? parseSettings(requiredOption(parsed.options, "settings")) : undefined;
    const periodicAllowances = parsed.options.has("periodic-allowances") ? parsePeriodicAllowances(requiredOption(parsed.options, "periodic-allowances")) : undefined;
    const occurrence = occurrenceOption(parsed.options);
    if (parsed.options.get("interval") === undefined && occurrence === undefined)
      throw new Error("Provide --interval or --occurrence");
    result = await api.commerce.updatePlan({
      appId: requiredOption(parsed.options, "app"),
      body: {
        amountMicros: integerOption(parsed.options, "amount-micros"),
        currency: requiredOption(parsed.options, "currency"),
        description: parsed.options.get("description"),
        featureTypes,
        features,
        includedMeters,
        ...parsed.options.get("interval") === undefined ? {} : {
          interval: (() => {
            const value = parsed.options.get("interval");
            if (value !== "month" && value !== "year" && value !== "one_time")
              throw new Error("--interval must be month, year, or one_time");
            return value;
          })()
        },
        occurrence: cadenceOccurrence(parsed.options.get("interval"), occurrence),
        key: requiredOption(parsed.options, "key"),
        meterAllowances,
        name: requiredOption(parsed.options, "name"),
        periodicAllowances,
        seatAllowance,
        settings,
        trialDays: parsed.options.has("trial-days") ? integerOption(parsed.options, "trial-days") : undefined
      },
      correlationId: requestId,
      environment,
      expectedRevision: integerOption(parsed.options, "expected-revision"),
      idempotencyKey: idempotencyKey(parsed.options),
      planId: requiredOption(parsed.options, "plan"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "plan-retire") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.retirePlan({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      expectedRevision: integerOption(parsed.options, "expected-revision"),
      idempotencyKey: idempotencyKey(parsed.options),
      planId: requiredOption(parsed.options, "plan"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "accounting") {
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.getPublisherAccounting({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "settle") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test")
      throw new Error("--environment must be test for settlement simulation");
    result = await api.commerce.createSettlement({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "reserves-release") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test")
      throw new Error("--environment must be test for reserve-release simulation");
    result = await api.commerce.releasePublisherReserves({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "payout") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test")
      throw new Error("--environment must be test for payout simulation");
    result = await api.commerce.simulatePayout({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      settlementId: requiredOption(parsed.options, "settlement"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "usage") {
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.recordUsage({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      customerRef: requiredOption(parsed.options, "customer-ref"),
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      meterKey: requiredOption(parsed.options, "meter-key"),
      quantity: integerOption(parsed.options, "quantity"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "refund") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.requestRefund({
      amountMinor: integerOption(parsed.options, "amount-minor"),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      currency: requiredOption(parsed.options, "currency"),
      environment: environment === "test" ? "test" : "production",
      idempotencyKey: idempotencyKey(parsed.options),
      invoiceId: requiredOption(parsed.options, "invoice"),
      paymentId: requiredOption(parsed.options, "payment-id"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "commerce" && action === "subscriptions") {
    sessionOnly(env);
    const commerceListFilters = commerceListFiltersForCli(parsed.options, requestId);
    result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.commerce.listSubscriptions({
      ...commerceListFilters,
      cursor: nextCursor,
      limit: nextLimit
    })) : await api.commerce.listSubscriptions({
      ...commerceListFilters,
      cursor,
      limit
    });
  } else if (resource === "commerce" && action === "credits") {
    sessionOnly(env);
    requiredOption(parsed.options, "app");
    requiredOption(parsed.options, "customer-workspace");
    const payerKind = requiredOption(parsed.options, "payer-kind");
    if (payerKind === "workspace")
      requiredOption(parsed.options, "payer-customer-id");
    result = await api.commerce.getCredits({
      appId: parsed.options.get("app"),
      correlationId: requestId,
      cursor,
      customerWorkspaceId: parsed.options.get("customer-workspace"),
      environment: parsed.options.get("environment"),
      meterKey: requiredOption(parsed.options, "meter-key"),
      pageSize: limit,
      payerCustomerId: parsed.options.get("payer-customer-id"),
      payerKind: commercePayerKind(parsed.options),
      unit: requiredOption(parsed.options, "unit")
    });
  } else if (resource === "commerce" && action === "credit-pools") {
    sessionOnly(env);
    requiredOption(parsed.options, "app");
    requiredOption(parsed.options, "customer-workspace");
    const payerKind = requiredOption(parsed.options, "payer-kind");
    if (payerKind === "workspace")
      requiredOption(parsed.options, "payer-customer-id");
    result = await api.commerce.listCreditPools({
      appId: parsed.options.get("app"),
      correlationId: requestId,
      cursor,
      customerWorkspaceId: parsed.options.get("customer-workspace"),
      environment: parsed.options.get("environment"),
      pageSize: limit,
      payerCustomerId: parsed.options.get("payer-customer-id"),
      payerKind: commercePayerKind(parsed.options)
    });
  } else if (resource === "commerce" && action === "invoices") {
    sessionOnly(env);
    const commerceListFilters = commerceListFiltersForCli(parsed.options, requestId);
    result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.commerce.listInvoices({
      ...commerceListFilters,
      cursor: nextCursor,
      limit: nextLimit
    })) : await api.commerce.listInvoices({
      ...commerceListFilters,
      cursor,
      limit
    });
  } else if (resource === "commerce" && action === "context") {
    sessionOnly(env);
    const purposeValue = parsed.options.get("purpose");
    if (purposeValue !== undefined && purposeValue !== "purchase" && purposeValue !== "billing")
      throw new Error("--purpose must be purchase or billing");
    result = collect ? await allContextChoices(cursor, limit, (nextCursor, nextLimit) => api.commerce.listContextChoices({
      appId: parsed.options.get("app"),
      correlationId: requestId,
      cursor: nextCursor,
      environment: parsed.options.get("environment"),
      limit: nextLimit,
      purpose: purposeValue
    })) : await api.commerce.listContextChoices({
      appId: parsed.options.get("app"),
      correlationId: requestId,
      cursor,
      environment: parsed.options.get("environment"),
      limit,
      purpose: purposeValue
    });
  } else if (resource === "commerce" && action === "quote") {
    sessionOnly(env);
    const environmentValue = parsed.options.get("environment");
    if (environmentValue !== undefined && environmentValue !== "test" && environmentValue !== "production")
      throw new Error("--environment must be test or production");
    const environment = environmentValue === undefined ? undefined : environmentValue === "test" ? "test" : "production";
    result = await api.commerce.createQuote({
      addOns: parsed.options.get("add-ons")?.split(",").filter(Boolean),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      discountCode: parsed.options.get("discount-code"),
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      planKey: requiredOption(parsed.options, "plan"),
      commerceContext: buyerCommerceContext(parsed.options),
      quantity: parsed.options.has("quantity") ? integerOption(parsed.options, "quantity") : undefined
    });
  } else if (resource === "commerce" && action === "quote-accept") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.commerce.acceptQuote({
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      quoteId: requiredOption(parsed.options, "quote"),
      termsDigest: requiredOption(parsed.options, "terms-digest"),
      commerceContext: buyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "checkout") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const environmentValue = parsed.options.get("environment");
    if (environmentValue !== undefined && environmentValue !== "test" && environmentValue !== "production")
      throw new Error("--environment must be test or production");
    const environment = environmentValue === undefined ? undefined : environmentValue === "test" ? "test" : "production";
    result = await api.commerce.createCheckout({
      acceptedTermsDigest: requiredOption(parsed.options, "terms-digest"),
      addOns: parsed.options.get("add-ons")?.split(",").filter(Boolean),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      idempotencyKey: idempotencyKey(parsed.options),
      planKey: requiredOption(parsed.options, "plan"),
      quantity: parsed.options.has("quantity") ? integerOption(parsed.options, "quantity") : undefined,
      returnUrl: requiredOption(parsed.options, "return-url"),
      commerceContext: buyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "addon-order-create") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const quantity = integerOption(parsed.options, "quantity");
    if (quantity < 1)
      throw new Error("--quantity must be a positive integer");
    const environmentValue = parsed.options.get("environment");
    if (environmentValue !== undefined && environmentValue !== "test" && environmentValue !== "production")
      throw new Error("--environment must be test or production");
    result = await api.commerce.createAddonOrder({
      addonRevisionId: requiredOption(parsed.options, "addon-revision"),
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment: environmentValue,
      idempotencyKey: idempotencyKey(parsed.options),
      quantity,
      commerceContext: requiredBuyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "addon-order") {
    sessionOnly(env);
    const environmentValue = parsed.options.get("environment");
    if (environmentValue !== undefined && environmentValue !== "test" && environmentValue !== "production")
      throw new Error("--environment must be test or production");
    const payerKind = commercePayerKind(parsed.options);
    if (!payerKind)
      throw new Error("Missing required option --payer-kind");
    result = await api.commerce.getAddonOrder({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      customerWorkspaceId: requiredOption(parsed.options, "customer-workspace"),
      environment: environmentValue,
      orderId: requiredOption(parsed.options, "order"),
      payerCustomerId: parsed.options.get("payer-customer-id"),
      payerKind
    });
  } else if (resource === "commerce" && action === "addon-order-checkout") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.commerce.createAddonOrderCheckout({
      acceptedTermsDigest: requiredOption(parsed.options, "terms-digest"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      orderId: requiredOption(parsed.options, "order"),
      returnUrl: requiredOption(parsed.options, "return-url"),
      commerceContext: requiredBuyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "addon-order-complete") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.commerce.completeAddonOrderCheckout({
      checkoutRef: requiredOption(parsed.options, "checkout"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      orderId: requiredOption(parsed.options, "order"),
      commerceContext: requiredBuyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "addon-orders") {
    sessionOnly(env);
    const purpose = commerceListPurpose(parsed.options) ?? "workspace";
    const payerKind = commercePayerKind(parsed.options);
    if (!payerKind)
      throw new Error("Missing required option --payer-kind");
    const listInput = (nextCursor, nextLimit) => api.commerce.listAddonOrders(purpose === "retained_billing" ? {
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      purpose: "retained_billing",
      payerKind: "personal",
      payerCustomerId: requiredOption(parsed.options, "payer-customer-id"),
      correlationId: requestId,
      cursor: nextCursor,
      limit: nextLimit
    } : {
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      customerWorkspaceId: requiredOption(parsed.options, "customer-workspace"),
      payerKind,
      payerCustomerId: parsed.options.get("payer-customer-id"),
      purpose: "workspace",
      correlationId: requestId,
      cursor: nextCursor,
      limit: nextLimit
    });
    result = collect ? await allPages(cursor, limit, listInput) : await listInput(cursor, limit);
  } else if (resource === "commerce" && action === "addon-order-cancel") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const atPeriodEnd = parsed.options.get("at-period-end");
    if (atPeriodEnd !== undefined && atPeriodEnd !== "true" && atPeriodEnd !== "false")
      throw new Error("--at-period-end must be true or false");
    result = await api.commerce.cancelAddonOrder({
      orderId: requiredOption(parsed.options, "order"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      atPeriodEnd: atPeriodEnd === undefined ? undefined : atPeriodEnd === "true",
      commerceContext: buyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "addon-refund") {
    requireConfirmation(parsed.options);
    result = await api.commerce.requestAddonRefund({
      workspaceId: requiredOption(parsed.options, "workspace"),
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      orderId: requiredOption(parsed.options, "order"),
      amountMinor: integerOption(parsed.options, "amount-minor"),
      currency: requiredOption(parsed.options, "currency"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options)
    });
  } else if (resource === "commerce" && action === "plan-purchase-refund") {
    requireConfirmation(parsed.options);
    result = await api.commerce.requestPlanPurchaseRefund({
      workspaceId: requiredOption(parsed.options, "workspace"),
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      purchaseId: requiredOption(parsed.options, "purchase"),
      amountMinor: integerOption(parsed.options, "amount-minor"),
      currency: requiredOption(parsed.options, "currency"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options)
    });
  } else if (resource === "commerce" && action === "reversals") {
    result = await api.commerce.listReversalReconciliations({
      workspaceId: requiredOption(parsed.options, "workspace"),
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      correlationId: requestId
    });
  } else if (resource === "commerce" && action === "reversal-candidates") {
    result = await api.commerce.getReversalCandidates({
      workspaceId: requiredOption(parsed.options, "workspace"),
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      decisionKey: requiredOption(parsed.options, "decision-key"),
      correlationId: requestId
    });
  } else if (resource === "commerce" && action === "reversal-resolve") {
    requireConfirmation(parsed.options);
    result = await api.commerce.resolveReversalReconciliation({
      workspaceId: requiredOption(parsed.options, "workspace"),
      appId: requiredOption(parsed.options, "app"),
      environment: environmentOption(parsed.options),
      decisionKey: requiredOption(parsed.options, "decision-key"),
      allocations: parseReversalAllocations(requiredOption(parsed.options, "allocations")),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options)
    });
  } else if (resource === "commerce" && action === "change") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const effectiveAtValue = requiredOption(parsed.options, "effective-at");
    if (effectiveAtValue !== "now" && effectiveAtValue !== "renewal")
      throw new Error("--effective-at must be now or renewal");
    const effectiveAt = effectiveAtValue === "now" ? "now" : "renewal";
    result = await api.commerce.changeSubscription({
      addOns: parsed.options.get("add-ons")?.split(",").filter(Boolean),
      correlationId: requestId,
      effectiveAt,
      idempotencyKey: idempotencyKey(parsed.options),
      planKey: parsed.options.get("plan"),
      quantity: parsed.options.has("quantity") ? integerOption(parsed.options, "quantity") : undefined,
      subscriptionRef: requiredOption(parsed.options, "subscription"),
      commerceContext: buyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && (action === "cancel" || action === "resume")) {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    const input = {
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      subscriptionRef: requiredOption(parsed.options, "subscription"),
      commerceContext: buyerCommerceContext(parsed.options),
      retainedCustomerId: parsed.options.get("retained-customer")
    };
    result = action === "cancel" ? await api.commerce.cancelSubscription(input) : await api.commerce.resumeSubscription(input);
  } else if (resource === "commerce" && action === "portal") {
    sessionOnly(env);
    result = await api.commerce.createPortalSession({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      returnUrl: requiredOption(parsed.options, "return-url"),
      commerceContext: buyerCommerceContext(parsed.options)
    });
  } else if (resource === "commerce" && action === "checkout-complete") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.commerce.completeCheckout({
      checkoutRef: requiredOption(parsed.options, "checkout"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options)
    });
  } else if (resource === "commerce" && action === "renewal") {
    sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.commerce.simulateMockRenewal({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "workspaces" && action === "list") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.workspaces.list({
      correlationId: requestId,
      cursor: nextCursor,
      limit: nextLimit
    })) : await api.workspaces.list({ correlationId: requestId, cursor, limit });
  } else if (resource === "workspaces" && action === "get") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    result = await api.workspaces.get({
      correlationId: requestId,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "workspaces" && action === "create") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.workspaces.create({
      correlationId: requestId,
      idempotencyKey: idempotencyKey(parsed.options),
      name: requiredOption(parsed.options, "name"),
      termsAccepted: true
    });
  } else if (resource === "app-workspaces" && action === "list") {
    const appSessionReference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
    if (appSessionReference) {
      const workspace = requiredOption(parsed.options, "workspace");
      const app = requiredOption(parsed.options, "app");
      const environment = requiredOption(parsed.options, "environment");
      if (environment !== "test" && environment !== "production")
        throw new Error("--environment must be test or production");
      result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.appSession.listPage({
        appId: app,
        correlationId: requestId,
        cursor: nextCursor,
        environment,
        limit: nextLimit,
        sessionReference: appSessionReference,
        workspaceId: workspace
      })) : await api.appCustomerWorkspaces.appSession.listPage({
        appId: app,
        correlationId: requestId,
        cursor,
        environment,
        limit,
        sessionReference: appSessionReference,
        workspaceId: workspace
      });
    } else {
      sessionOnly(env);
      result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.listPage({
        connectionId: requiredOption(parsed.options, "connection"),
        correlationId: requestId,
        cursor: nextCursor,
        environmentId: parsed.options.get("environment-id"),
        limit: nextLimit
      })) : await api.appCustomerWorkspaces.listPage({
        connectionId: requiredOption(parsed.options, "connection"),
        correlationId: requestId,
        cursor,
        environmentId: parsed.options.get("environment-id"),
        limit
      });
    }
  } else if (resource === "app-workspaces" && action === "create") {
    requireConfirmation(parsed.options);
    const expectedPolicyRevision = parsed.options.has("policy-revision") ? integerOption(parsed.options, "policy-revision") : undefined;
    const appSessionReference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
    if (appSessionReference) {
      result = await api.appCustomerWorkspaces.appSession.create({
        appId: requiredOption(parsed.options, "app"),
        correlationId: requestId,
        displayName: requiredOption(parsed.options, "name"),
        environment: requiredOption(parsed.options, "environment"),
        expectedPolicyRevision,
        idempotencyKey: idempotencyKey(parsed.options),
        sessionReference: appSessionReference,
        workspaceId: requiredOption(parsed.options, "workspace")
      });
    } else {
      sessionOnly(env);
      result = await api.appCustomerWorkspaces.create({
        connectionId: requiredOption(parsed.options, "connection"),
        correlationId: requestId,
        displayName: requiredOption(parsed.options, "name"),
        environmentId: requiredOption(parsed.options, "environment-id"),
        expectedPolicyRevision,
        idempotencyKey: idempotencyKey(parsed.options)
      });
    }
  } else if (resource === "app-workspaces" && action === "get") {
    const appSessionReference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
    if (appSessionReference) {
      result = await api.appCustomerWorkspaces.appSession.get({
        appId: requiredOption(parsed.options, "app"),
        correlationId: requestId,
        customerWorkspaceId: requiredOption(parsed.options, "customer-workspace"),
        environment: requiredOption(parsed.options, "environment"),
        sessionReference: appSessionReference,
        workspaceId: requiredOption(parsed.options, "workspace")
      });
    } else {
      sessionOnly(env);
      result = await api.appCustomerWorkspaces.get({
        connectionId: requiredOption(parsed.options, "connection"),
        correlationId: requestId,
        customerWorkspaceId: requiredOption(parsed.options, "customer-workspace")
      });
    }
  } else if (resource === "app-workspaces" && action === "rename") {
    requireConfirmation(parsed.options);
    const expectedVersion = integerOption(parsed.options, "version");
    if (expectedVersion < 1)
      throw new Error("--version must be a positive integer");
    const appSessionReference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
    if (appSessionReference) {
      result = await api.appCustomerWorkspaces.appSession.rename({
        appId: requiredOption(parsed.options, "app"),
        correlationId: requestId,
        customerWorkspaceId: requiredOption(parsed.options, "customer-workspace"),
        displayName: requiredOption(parsed.options, "name"),
        environment: requiredOption(parsed.options, "environment"),
        expectedVersion,
        idempotencyKey: idempotencyKey(parsed.options),
        sessionReference: appSessionReference,
        workspaceId: requiredOption(parsed.options, "workspace")
      });
    } else {
      sessionOnly(env);
      result = await api.appCustomerWorkspaces.rename({
        connectionId: requiredOption(parsed.options, "connection"),
        correlationId: requestId,
        customerWorkspaceId: requiredOption(parsed.options, "customer-workspace"),
        displayName: requiredOption(parsed.options, "name"),
        expectedVersion,
        idempotencyKey: idempotencyKey(parsed.options)
      });
    }
  } else if (resource === "app-workspaces" && (action === "configuration-get" || action === "configuration-update")) {
    const appSessionReference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
    if (action === "configuration-update")
      requireConfirmation(parsed.options);
    const input = {
      customerWorkspaceId: requiredOption(parsed.options, "customer-workspace")
    };
    if (action === "configuration-get") {
      if (appSessionReference) {
        result = await api.appCustomerWorkspaces.appSession.getConfiguration({
          ...input,
          appId: requiredOption(parsed.options, "app"),
          correlationId: requestId,
          environment: requiredOption(parsed.options, "environment"),
          sessionReference: appSessionReference,
          workspaceId: requiredOption(parsed.options, "workspace")
        });
      } else {
        sessionOnly(env);
        result = await api.appCustomerWorkspaces.getConfiguration({
          ...input,
          connectionId: requiredOption(parsed.options, "connection"),
          correlationId: requestId
        });
      }
    } else {
      const parsedOverrides = decodeAppCustomerWorkspaceSettingValues(parseJsonObject(requiredOption(parsed.options, "overrides")));
      if (!parsedOverrides.ok)
        throw new Error("--overrides must contain only string, number, or boolean setting values");
      const overrides = parsedOverrides.value;
      const expectedVersion = integerOption(parsed.options, "version");
      const expectedPolicyRevision = integerOption(parsed.options, "policy-revision");
      if (appSessionReference) {
        result = await api.appCustomerWorkspaces.appSession.updateConfiguration({
          ...input,
          appId: requiredOption(parsed.options, "app"),
          correlationId: requestId,
          environment: requiredOption(parsed.options, "environment"),
          expectedPolicyRevision,
          expectedVersion,
          idempotencyKey: idempotencyKey(parsed.options),
          overrides,
          sessionReference: appSessionReference,
          workspaceId: requiredOption(parsed.options, "workspace")
        });
      } else {
        sessionOnly(env);
        result = await api.appCustomerWorkspaces.updateConfiguration({
          ...input,
          connectionId: requiredOption(parsed.options, "connection"),
          correlationId: requestId,
          expectedPolicyRevision,
          expectedVersion,
          idempotencyKey: idempotencyKey(parsed.options),
          overrides
        });
      }
    }
  } else if (resource === "app-workspaces" && action === "policy-get") {
    result = await api.appCustomerWorkspaces.getPolicy({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment: requiredOption(parsed.options, "environment"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "app-workspaces" && action === "policy-save") {
    requireConfirmation(parsed.options);
    const policy = decodeCustomerWorkspacePolicyDocument(parseJsonObject(requiredOption(parsed.options, "policy")));
    if (!policy.ok)
      throw new Error("--policy must be a valid customer workspace policy document");
    result = await api.appCustomerWorkspaces.updatePolicyDraft({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment: requiredOption(parsed.options, "environment"),
      expectedVersion: integerOption(parsed.options, "version"),
      idempotencyKey: idempotencyKey(parsed.options),
      policy: policy.value,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "app-workspaces" && action === "policy-publish") {
    requireConfirmation(parsed.options);
    result = await api.appCustomerWorkspaces.publishPolicy({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment: requiredOption(parsed.options, "environment"),
      expectedVersion: integerOption(parsed.options, "version"),
      idempotencyKey: idempotencyKey(parsed.options),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "app-workspaces" && (action === "members-list" || action === "invitations-list" || action === "roles-list" || action === "seats" || action === "permission-evaluate" || action === "access-evaluate")) {
    const path = memberPath(parsed.options, env, requestId);
    if ("connectionId" in path) {
      if (action === "members-list")
        result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.members.listMembers({
          ...path,
          cursor: nextCursor,
          limit: nextLimit
        })) : await api.appCustomerWorkspaces.members.listMembers({
          ...path,
          cursor,
          limit
        });
      else if (action === "invitations-list")
        result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.members.listInvitations({
          ...path,
          cursor: nextCursor,
          limit: nextLimit
        })) : await api.appCustomerWorkspaces.members.listInvitations({
          ...path,
          cursor,
          limit
        });
      else if (action === "roles-list")
        result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.members.listRoleDefinitions({
          ...path,
          cursor: nextCursor,
          limit: nextLimit
        })) : await api.appCustomerWorkspaces.members.listRoleDefinitions({
          ...path,
          cursor,
          limit
        });
      else if (action === "seats")
        result = await api.appCustomerWorkspaces.members.getSeatState(path);
      else if (action === "permission-evaluate")
        result = await api.appCustomerWorkspaces.members.evaluateRolePermission({ ...path, actionKey: requiredOption(parsed.options, "action") });
      else
        result = await api.appCustomerWorkspaces.members.evaluateWorkspaceAccess({
          ...path,
          ...parseWorkspaceAccessRequest(parsed.options)
        });
    } else {
      if (action === "members-list")
        result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.appSession.members.listMembers({
          ...path,
          cursor: nextCursor,
          limit: nextLimit
        })) : await api.appCustomerWorkspaces.appSession.members.listMembers({
          ...path,
          cursor,
          limit
        });
      else if (action === "invitations-list")
        result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.appSession.members.listInvitations({
          ...path,
          cursor: nextCursor,
          limit: nextLimit
        })) : await api.appCustomerWorkspaces.appSession.members.listInvitations({
          ...path,
          cursor,
          limit
        });
      else if (action === "roles-list")
        result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appCustomerWorkspaces.appSession.members.listRoleDefinitions({
          ...path,
          cursor: nextCursor,
          limit: nextLimit
        })) : await api.appCustomerWorkspaces.appSession.members.listRoleDefinitions({ ...path, cursor, limit });
      else if (action === "seats")
        result = await api.appCustomerWorkspaces.appSession.members.getSeatState(path);
      else if (action === "permission-evaluate")
        result = await api.appCustomerWorkspaces.appSession.members.evaluateRolePermission({ ...path, actionKey: requiredOption(parsed.options, "action") });
      else
        result = await api.appCustomerWorkspaces.appSession.members.evaluateWorkspaceAccess({
          ...path,
          ...parseWorkspaceAccessRequest(parsed.options)
        });
    }
  } else if (resource === "app-workspaces" && action === "invite") {
    requireConfirmation(parsed.options);
    const path = memberPath(parsed.options, env, requestId);
    result = await callMembers(path, (members, memberPath2) => members.invite({
      ...memberPath2,
      expiresAt: requiredOption(parsed.options, "expires-at"),
      expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
      idempotencyKey: idempotencyKey(parsed.options),
      locale: parsed.options.get("locale") ?? "en",
      recipientEmail: requiredOption(parsed.options, "email"),
      requestedRoles: roleReferences(parsed.options)
    }), (members, memberPath2) => members.invite({
      ...memberPath2,
      expiresAt: requiredOption(parsed.options, "expires-at"),
      expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
      idempotencyKey: idempotencyKey(parsed.options),
      locale: parsed.options.get("locale") ?? "en",
      recipientEmail: requiredOption(parsed.options, "email"),
      requestedRoles: roleReferences(parsed.options)
    }));
  } else if (resource === "app-workspaces" && (action === "invitation-revoke" || action === "invitation-resend" || action === "invitation-retry")) {
    requireConfirmation(parsed.options);
    const path = memberPath(parsed.options, env, requestId);
    if (action === "invitation-retry") {
      result = await callMembers(path, (members, memberPath2) => members.retryInvitationDelivery({
        ...memberPath2,
        deliveryAttempt: integerOption(parsed.options, "delivery-attempt"),
        expectedInvitationVersion: integerOption(parsed.options, "expected-invitation-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        invitationId: requiredOption(parsed.options, "invitation")
      }), (members, memberPath2) => members.retryInvitationDelivery({
        ...memberPath2,
        deliveryAttempt: integerOption(parsed.options, "delivery-attempt"),
        expectedInvitationVersion: integerOption(parsed.options, "expected-invitation-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        invitationId: requiredOption(parsed.options, "invitation")
      }));
    } else
      result = await callMembers(path, (members, memberPath2) => {
        const input = {
          ...memberPath2,
          expectedInvitationVersion: integerOption(parsed.options, "expected-invitation-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          invitationId: requiredOption(parsed.options, "invitation")
        };
        return action === "invitation-revoke" ? members.revokeInvitation(input) : members.resendInvitation(input);
      }, (members, memberPath2) => {
        const input = {
          ...memberPath2,
          expectedInvitationVersion: integerOption(parsed.options, "expected-invitation-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          invitationId: requiredOption(parsed.options, "invitation")
        };
        return action === "invitation-revoke" ? members.revokeInvitation(input) : members.resendInvitation(input);
      });
  } else if (resource === "app-workspaces" && (action === "member-suspend" || action === "member-resume" || action === "member-remove" || action === "member-leave" || action === "ownership-transfer" || action === "seat-limit")) {
    requireConfirmation(parsed.options);
    const path = memberPath(parsed.options, env, requestId);
    if (action === "seat-limit") {
      const rawLimit = parsed.options.get("limit");
      const limitValue = rawLimit === undefined || rawLimit === "unlimited" ? null : integerOption(parsed.options, "limit");
      result = await callMembers(path, (members, memberPath2) => members.updateOperatingLimit({
        ...memberPath2,
        expectedVersion: integerOption(parsed.options, "expected-version"),
        expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
        idempotencyKey: idempotencyKey(parsed.options),
        limit: limitValue
      }), (members, memberPath2) => members.updateOperatingLimit({
        ...memberPath2,
        expectedVersion: integerOption(parsed.options, "expected-version"),
        expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
        idempotencyKey: idempotencyKey(parsed.options),
        limit: limitValue
      }));
    } else if (action === "ownership-transfer") {
      result = await callMembers(path, (members, memberPath2) => members.transferOwnership({
        ...memberPath2,
        expectedTargetMembershipVersion: integerOption(parsed.options, "expected-target-membership-version"),
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        targetMembershipId: requiredOption(parsed.options, "target-membership")
      }), (members, memberPath2) => members.transferOwnership({
        ...memberPath2,
        expectedTargetMembershipVersion: integerOption(parsed.options, "expected-target-membership-version"),
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        targetMembershipId: requiredOption(parsed.options, "target-membership")
      }));
    } else if (action === "member-leave") {
      result = await callMembers(path, (members, memberPath2) => members.leaveWorkspace({
        ...memberPath2,
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options)
      }), (members, memberPath2) => members.leaveWorkspace({
        ...memberPath2,
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options)
      }));
    } else if (action === "member-resume") {
      result = await callMembers(path, (members, memberPath2) => members.resumeMember({
        ...memberPath2,
        expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        membershipId: requiredOption(parsed.options, "membership")
      }), (members, memberPath2) => members.resumeMember({
        ...memberPath2,
        expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        membershipId: requiredOption(parsed.options, "membership")
      }));
    } else {
      result = await callMembers(path, (members, memberPath2) => {
        const input = {
          ...memberPath2,
          ...parsed.options.has("expected-policy-revision") ? {
            expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision")
          } : {},
          expectedVersion: integerOption(parsed.options, "expected-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          membershipId: requiredOption(parsed.options, "membership")
        };
        return action === "member-suspend" ? members.suspendMember(input) : members.removeMember(input);
      }, (members, memberPath2) => {
        const input = {
          ...memberPath2,
          ...parsed.options.has("expected-policy-revision") ? {
            expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision")
          } : {},
          expectedVersion: integerOption(parsed.options, "expected-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          membershipId: requiredOption(parsed.options, "membership")
        };
        return action === "member-suspend" ? members.suspendMember(input) : members.removeMember(input);
      });
    }
  } else if (resource === "app-workspaces" && (action === "roles-create" || action === "roles-update" || action === "roles-deprecate" || action === "roles-assign" || action === "roles-remove")) {
    requireConfirmation(parsed.options);
    const path = memberPath(parsed.options, env, requestId);
    if (action === "roles-assign" || action === "roles-remove") {
      result = await callMembers(path, (members, memberPath2) => {
        const input = {
          ...memberPath2,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          membershipId: requiredOption(parsed.options, "membership"),
          roles: roleReferences(parsed.options)
        };
        return action === "roles-assign" ? members.assignRoles(input) : members.removeRoles(input);
      }, (members, memberPath2) => {
        const input = {
          ...memberPath2,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          membershipId: requiredOption(parsed.options, "membership"),
          roles: roleReferences(parsed.options)
        };
        return action === "roles-assign" ? members.assignRoles(input) : members.removeRoles(input);
      });
    } else {
      const key2 = requiredOption(parsed.options, "key");
      const actionKeys = JSON.parse(requiredOption(parsed.options, "actions"));
      if (!Array.isArray(actionKeys) || actionKeys.some((item) => typeof item !== "string"))
        throw new Error("--actions must be a JSON array of strings");
      if (action === "roles-create") {
        result = await callMembers(path, (members, memberPath2) => members.createRoleDefinition({
          ...memberPath2,
          actionKeys,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          key: key2,
          label: requiredOption(parsed.options, "label")
        }), (members, memberPath2) => members.createRoleDefinition({
          ...memberPath2,
          actionKeys,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          key: key2,
          label: requiredOption(parsed.options, "label")
        }));
      } else {
        result = await callMembers(path, (members, memberPath2) => action === "roles-update" ? members.updateRoleDefinition({
          ...memberPath2,
          actionKeys,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          expectedWorkspaceVersion: integerOption(parsed.options, "expected-workspace-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          label: requiredOption(parsed.options, "label"),
          roleKey: key2
        }) : members.deprecateRoleDefinition({
          ...memberPath2,
          actionKeys,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          expectedWorkspaceVersion: integerOption(parsed.options, "expected-workspace-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          label: requiredOption(parsed.options, "label"),
          roleKey: key2
        }), (members, memberPath2) => action === "roles-update" ? members.updateRoleDefinition({
          ...memberPath2,
          actionKeys,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          expectedWorkspaceVersion: integerOption(parsed.options, "expected-workspace-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          label: requiredOption(parsed.options, "label"),
          roleKey: key2
        }) : members.deprecateRoleDefinition({
          ...memberPath2,
          actionKeys,
          expectedPolicyRevision: integerOption(parsed.options, "expected-policy-revision"),
          expectedVersion: integerOption(parsed.options, "expected-version"),
          expectedWorkspaceVersion: integerOption(parsed.options, "expected-workspace-version"),
          idempotencyKey: idempotencyKey(parsed.options),
          label: requiredOption(parsed.options, "label"),
          roleKey: key2
        }));
      }
    }
  } else if (resource === "app-workspaces" && (action === "invitation-preview" || action === "invitation-accept" || action === "invitation-decline")) {
    const token = invitationToken(env);
    const invitationId = requiredOption(parsed.options, "invitation");
    const reference = env.AUTHLESS_APP_SESSION_REFERENCE?.trim();
    if (action !== "invitation-preview")
      requireConfirmation(parsed.options);
    const expectedInvitationVersion = action === "invitation-preview" ? undefined : integerOption(parsed.options, "expected-invitation-version");
    const recipientIdempotencyKey = action === "invitation-preview" ? undefined : idempotencyKey(parsed.options);
    if (reference) {
      const input = {
        appId: requiredOption(parsed.options, "app"),
        correlationId: requestId,
        environment: environmentOption(parsed.options),
        invitationId,
        sessionReference: reference,
        token,
        workspaceId: requiredOption(parsed.options, "workspace")
      };
      result = action === "invitation-preview" ? await api.appCustomerWorkspaces.appSession.members.getInvitation(input) : action === "invitation-accept" ? await api.appCustomerWorkspaces.appSession.members.acceptInvitation({
        ...input,
        expectedInvitationVersion: expectedInvitationVersion ?? 0,
        idempotencyKey: recipientIdempotencyKey ?? ""
      }) : await api.appCustomerWorkspaces.appSession.members.declineInvitation({
        ...input,
        expectedInvitationVersion: expectedInvitationVersion ?? 0,
        idempotencyKey: recipientIdempotencyKey ?? ""
      });
    } else {
      sessionOnly(env);
      const input = {
        correlationId: requestId,
        invitationId,
        token
      };
      result = action === "invitation-preview" ? await api.appCustomerWorkspaces.members.getInvitation(input) : action === "invitation-accept" ? await api.appCustomerWorkspaces.members.acceptInvitation({
        ...input,
        expectedInvitationVersion: expectedInvitationVersion ?? 0,
        idempotencyKey: recipientIdempotencyKey ?? ""
      }) : await api.appCustomerWorkspaces.members.declineInvitation({
        ...input,
        expectedInvitationVersion: expectedInvitationVersion ?? 0,
        idempotencyKey: recipientIdempotencyKey ?? ""
      });
    }
  } else if (resource === "apps" && action === "list") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    const workspaceId = requiredOption(parsed.options, "workspace");
    result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.apps.list({
      correlationId: requestId,
      cursor: nextCursor,
      limit: nextLimit,
      workspaceId
    })) : await api.apps.list({
      correlationId: requestId,
      cursor,
      limit,
      workspaceId
    });
  } else if (resource === "apps" && action === "create") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    requireConfirmation(parsed.options);
    result = await api.apps.create({
      correlationId: requestId,
      description: parsed.options.get("description") ?? "",
      idempotencyKey: idempotencyKey(parsed.options),
      name: requiredOption(parsed.options, "name"),
      ownerContactEmail: requiredOption(parsed.options, "owner-email"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "apps" && action === "update") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth && !env.AUTHLESS_WORKSPACE_KEY?.trim())
      throw new Error("This command requires an authenticated session or AUTHLESS_WORKSPACE_KEY.");
    requireConfirmation(parsed.options);
    result = await api.apps.updateMetadata({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      description: requiredOption(parsed.options, "description"),
      expectedVersion: integerOption(parsed.options, "version"),
      name: requiredOption(parsed.options, "name"),
      ownerContactEmail: requiredOption(parsed.options, "owner-email"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "apps" && action === "environment") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    const environment = requiredOption(parsed.options, "environment");
    if (environment !== "test" && environment !== "production")
      throw new Error("--environment must be test or production");
    result = await api.apps.getEnvironment({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "policy") {
    const policyInput = {
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      environment: requiredOption(parsed.options, "environment"),
      workspaceId: requiredOption(parsed.options, "workspace")
    };
    if (policyInput.environment !== "test" && policyInput.environment !== "production")
      throw new Error("--environment must be test or production");
    if (action === "get") {
      result = await api.policies.get(policyInput);
    } else if (action === "history") {
      result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.policies.history({
        ...policyInput,
        cursor: nextCursor,
        limit: nextLimit
      })) : await api.policies.history({ ...policyInput, cursor, limit });
    } else if (action === "revision") {
      result = await api.policies.revision({
        ...policyInput,
        version: integerOption(parsed.options, "version")
      });
    } else if (action === "save") {
      requireConfirmation(parsed.options);
      result = await api.policies.saveDraft({
        ...policyInput,
        definition: parseJsonObject(requiredOption(parsed.options, "definition")),
        expectedDraftVersion: integerOption(parsed.options, "expected-draft-version"),
        idempotencyKey: idempotencyKey(parsed.options)
      });
    } else if (action === "activate") {
      requireConfirmation(parsed.options);
      result = await api.policies.activate({
        ...policyInput,
        confirmed: true,
        expectedDraftVersion: integerOption(parsed.options, "expected-draft-version"),
        idempotencyKey: idempotencyKey(parsed.options)
      });
    } else if (action === "restore") {
      requireConfirmation(parsed.options);
      result = await api.policies.restore({
        ...policyInput,
        expectedDraftVersion: integerOption(parsed.options, "expected-draft-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        version: integerOption(parsed.options, "version")
      });
    } else {
      throw new Error(`Unknown policy command: ${action}`);
    }
  } else if (resource === "principals") {
    const workspaceId = requiredOption(parsed.options, "workspace");
    if (action === "list") {
      result = await api.workspaceCredentials.listPrincipals({
        correlationId: requestId,
        workspaceId
      });
    } else if (action === "get") {
      result = await api.workspaceCredentials.getPrincipal({
        correlationId: requestId,
        principalId: requiredOption(parsed.options, "principal"),
        workspaceId
      });
    } else if (action === "status") {
      requireConfirmation(parsed.options);
      const status = requiredOption(parsed.options, "status");
      if (status !== "active" && status !== "suspended" && status !== "revoked")
        throw new Error("--status must be active, suspended, or revoked");
      result = await api.workspaceCredentials.changePrincipalStatus({
        correlationId: requestId,
        expectedVersion: integerOption(parsed.options, "expected-version"),
        principalId: requiredOption(parsed.options, "principal"),
        status,
        workspaceId
      });
    } else {
      throw new Error(`Unknown principals command: ${action}`);
    }
  } else if (resource === "credentials") {
    const workspaceId = requiredOption(parsed.options, "workspace");
    if (action === "principal") {
      requireConfirmation(parsed.options);
      result = await api.workspaceCredentials.createPrincipal({
        correlationId: requestId,
        name: requiredOption(parsed.options, "name"),
        restrictions: workspaceRestrictions(parsed.options),
        scopes: workspaceScopeOption(parsed.options),
        workspaceId
      });
    } else if (action === "issue") {
      requireConfirmation(parsed.options);
      result = await retainIssuedWorkspaceSecret(await api.workspaceCredentials.issue({
        correlationId: requestId,
        expiresAt: parsed.options.get("expires-at"),
        idempotencyKey: idempotencyKey(parsed.options),
        name: requiredOption(parsed.options, "name"),
        principalId: requiredOption(parsed.options, "principal"),
        restrictions: workspaceRestrictions(parsed.options),
        scopes: workspaceScopeOption(parsed.options),
        workspaceId
      }));
    } else if (action === "list") {
      result = await api.workspaceCredentials.list({
        correlationId: requestId,
        principalId: requiredOption(parsed.options, "principal"),
        workspaceId
      });
    } else if (action === "rotate") {
      requireConfirmation(parsed.options);
      result = await retainIssuedWorkspaceSecret(await api.workspaceCredentials.rotate({
        correlationId: requestId,
        credentialId: requiredOption(parsed.options, "credential"),
        expiresAt: parsed.options.get("expires-at"),
        expectedVersion: integerOption(parsed.options, "expected-version"),
        idempotencyKey: idempotencyKey(parsed.options),
        overlapSeconds: integerOption(parsed.options, "overlap-seconds"),
        principalId: requiredOption(parsed.options, "principal"),
        workspaceId
      }));
    } else if (action === "revoke") {
      requireConfirmation(parsed.options);
      result = await api.workspaceCredentials.revoke({
        correlationId: requestId,
        credentialId: requiredOption(parsed.options, "credential"),
        expectedVersion: integerOption(parsed.options, "expected-version"),
        principalId: requiredOption(parsed.options, "principal"),
        workspaceId
      });
    } else {
      throw new Error(`Unknown credentials command: ${action}`);
    }
  } else if (resource === "memberships" && action === "list") {
    const appId = requiredOption(parsed.options, "app");
    const workspaceId = requiredOption(parsed.options, "workspace");
    const query2 = parsed.options.get("query");
    const status = membershipStatus(parsed.options.get("status"));
    result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.appMemberships.list({
      appId,
      correlationId: requestId,
      cursor: nextCursor,
      limit: nextLimit,
      query: query2,
      status,
      workspaceId
    })) : await api.appMemberships.list({
      appId,
      correlationId: requestId,
      cursor,
      limit,
      query: query2,
      status,
      workspaceId
    });
  } else if (resource === "memberships" && action === "get") {
    result = await api.appMemberships.get({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      membershipId: requiredOption(parsed.options, "membership"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "memberships" && action === "invite") {
    requireConfirmation(parsed.options);
    result = await api.appMemberships.invite({
      appId: requiredOption(parsed.options, "app"),
      confirmed: true,
      correlationId: requestId,
      customerReference: parsed.options.get("customer-reference"),
      email: requiredOption(parsed.options, "email"),
      idempotencyKey: idempotencyKey(parsed.options),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "memberships" && action === "status") {
    requireConfirmation(parsed.options);
    const actionValue = requiredOption(parsed.options, "action");
    if (!["activate", "delete", "revoke", "suspend"].includes(actionValue))
      throw new Error("--action must be activate, delete, revoke, or suspend");
    const reason = requiredOption(parsed.options, "reason");
    if (![
      "access_ended",
      "administrator_action",
      "approval_granted",
      "data_retention_complete",
      "policy_violation",
      "security_review"
    ].includes(reason))
      throw new Error("--reason is not supported");
    result = await api.appMemberships.changeStatus({
      action: actionValue,
      appId: requiredOption(parsed.options, "app"),
      confirmed: true,
      correlationId: requestId,
      expectedVersion: integerOption(parsed.options, "expected-version"),
      idempotencyKey: idempotencyKey(parsed.options),
      membershipId: requiredOption(parsed.options, "membership"),
      reason,
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "access" && action === "get") {
    result = await api.appAccess.get({
      appId: requiredOption(parsed.options, "app"),
      correlationId: requestId,
      membershipId: requiredOption(parsed.options, "membership"),
      workspaceId: requiredOption(parsed.options, "workspace")
    });
  } else if (resource === "access" && (action === "grant-role" || action === "grant-entitlement")) {
    requireConfirmation(parsed.options);
    const common = {
      appId: requiredOption(parsed.options, "app"),
      confirmed: true,
      correlationId: requestId,
      expectedDefinitionVersion: integerOption(parsed.options, "expected-definition-version"),
      idempotencyKey: idempotencyKey(parsed.options),
      key: requiredOption(parsed.options, "key"),
      membershipId: requiredOption(parsed.options, "membership"),
      source: requiredOption(parsed.options, "source"),
      workspaceId: requiredOption(parsed.options, "workspace")
    };
    result = action === "grant-role" ? await api.appAccess.grantRole(common) : await api.appAccess.grantEntitlement({
      ...common,
      expiresAt: parsed.options.get("expires-at")
    });
  } else if (resource === "access" && (action === "revoke-role" || action === "revoke-entitlement")) {
    requireConfirmation(parsed.options);
    const common = {
      appId: requiredOption(parsed.options, "app"),
      confirmed: true,
      correlationId: requestId,
      expectedGrantVersion: integerOption(parsed.options, "expected-grant-version"),
      grantId: requiredOption(parsed.options, "grant-id"),
      idempotencyKey: idempotencyKey(parsed.options),
      membershipId: requiredOption(parsed.options, "membership"),
      workspaceId: requiredOption(parsed.options, "workspace")
    };
    result = action === "revoke-role" ? await api.appAccess.revokeRole(common) : await api.appAccess.revokeEntitlement(common);
  } else if (resource === "audit" && action === "list") {
    if (!env.AUTHLESS_SESSION_TOKEN?.trim() && !storedOAuth)
      sessionOnly(env);
    const workspaceId = requiredOption(parsed.options, "workspace");
    result = collect ? await allPages(cursor, limit, (nextCursor, nextLimit) => api.auditEvents.list({
      correlationId: requestId,
      cursor: nextCursor,
      limit: nextLimit,
      workspaceId
    })) : await api.auditEvents.list({
      correlationId: requestId,
      cursor,
      limit,
      workspaceId
    });
  } else if (resource === "merchant") {
    sessionOnly(env);
    const workspaceId = requiredOption(parsed.options, "workspace");
    if (action === "show") {
      result = await api.merchant.get({
        correlationId: requestId,
        workspaceId
      });
    } else if (action === "save") {
      requireConfirmation(parsed.options);
      result = await api.merchant.save({
        correlationId: requestId,
        country: merchantCountry(parsed.options),
        legalName: requiredOption(parsed.options, "legal-name"),
        workspaceId
      });
    } else {
      throw new Error(`Unknown merchant command: ${action}`);
    }
  } else {
    throw new Error(`Unknown command: ${parsed.command.join(" ")}`);
  }
  write(outputFormat === "human" ? humanResult(result) : JSON.stringify(result, null, 2));
  return 0;
}
function formatCliError(error) {
  if (error instanceof AuthlessApiError)
    return JSON.stringify({
      error: error.code,
      ...error.field ? { field: error.field } : {},
      status: error.status,
      correlationId: error.correlationId,
      retrySafety: error.retrySafety
    });
  const message = error instanceof Error ? error.message : "Unknown CLI error";
  return message.replace(/((?:AUTHLESS_(?:SESSION_TOKEN|APP_CREDENTIAL|WORKSPACE_KEY)|access_token|client_secret|token)=)[^\s&]+/giu, "$1[redacted]");
}
if (import.meta.main) {
  try {
    process.exitCode = await executeCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${formatCliError(error)}
`);
    process.exitCode = 1;
  }
}
export {
  formatCliError,
  executeCli
};

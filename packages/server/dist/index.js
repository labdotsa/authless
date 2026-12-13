// ../contracts/src/runtime-schema.ts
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
// ../contracts/src/failure.ts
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
// ../core/src/policy/domain.ts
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
// ../contracts/src/personal-wire.generated.ts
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
// ../core/src/app-commerce/billing-occurrence.ts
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
// src/generated.ts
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
var beginGuestConversionIntentOperation = {
  authorization: "guest",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/guest-conversion/intents",
  retrySafety: "unsafe",
  status: "experimental"
};
var getGuestConversionIntentOperation = {
  authorization: "public",
  method: "GET",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/guest-conversion/intents/{intent}",
  retrySafety: "safe",
  status: "experimental"
};
var confirmGuestConversionOperation = {
  authorization: "public",
  method: "POST",
  path: "/workspaces/{workspaceId}/apps/{appId}/{environment}/guest-conversion",
  retrySafety: "unsafe",
  status: "experimental"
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

// src/app-customer-workspace-members.ts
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

// src/app-customer-workspaces.ts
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

// src/app-profiles.ts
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

// src/apps.ts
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

// src/audit.ts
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

// src/billing.ts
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

// src/transport.ts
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

// src/bulk-access.ts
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

// src/commerce.ts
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

// src/memberships.ts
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

// src/merchant.ts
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

// src/online-sessions.ts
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

// src/policies.ts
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

// src/workspace-credentials.ts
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

// src/workspaces.ts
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

// src/app-session.ts
import { randomBytes, timingSafeEqual } from "node:crypto";
var token = () => randomBytes(32).toString("base64url");
function createAppSessionAdapter(store, now = () => Date.now()) {
  const create = async (accountSubject, ttlSeconds = 3600) => {
    if (!accountSubject || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86400)
      throw new TypeError("Invalid app session input");
    const record2 = {
      accountSubject,
      csrfToken: token(),
      id: token(),
      expiresAt: now() + ttlSeconds * 1000
    };
    await store.create(record2);
    return record2;
  };
  const read = async (id2) => {
    if (!id2)
      return null;
    const record2 = await store.read(id2);
    if (!record2 || record2.expiresAt <= now()) {
      if (record2)
        await store.delete(record2.id);
      return null;
    }
    return record2;
  };
  const rotate = async (id2, accountSubject, ttlSeconds = 3600) => {
    const current = await read(id2);
    if (!current)
      return null;
    const next = await create(accountSubject, ttlSeconds);
    await store.delete(current.id);
    return next;
  };
  return {
    create,
    read,
    rotate,
    clear: (id2) => store.delete(id2),
    switchAccount: rotate,
    verifyCsrf: (record2, candidate) => {
      const expected = Buffer.from(record2.csrfToken);
      const actual = Buffer.from(candidate);
      return expected.length === actual.length && timingSafeEqual(expected, actual);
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
function requireSameOrigin(request, expectedOrigin) {
  if (request.headers.get("origin") !== expectedOrigin)
    throw new Error("origin_forbidden");
}
function requireCsrf(session2, request, adapter) {
  const candidate = request.headers.get("x-csrf-token");
  if (!candidate || !adapter.verifyCsrf(session2, candidate))
    throw new Error("csrf_failed");
}
// src/custom-authentication.ts
function binding(input) {
  return {
    appId: input.appId,
    browserSessionBinding: input.browserSessionBinding,
    clientId: input.clientId,
    codeChallenge: input.codeChallenge,
    environmentId: input.environmentId,
    method: input.method,
    mode: input.mode,
    nonce: input.nonce,
    origin: input.origin,
    policyVersion: input.policyVersion,
    principalMode: input.principalMode,
    redirectUri: input.redirectUri,
    requestedScopes: input.requestedScopes,
    state: input.state,
    workspaceId: input.workspaceId
  };
}
function path(transactionId, operation4) {
  return `/v1/custom-auth/transactions/${encodeURIComponent(transactionId)}${operation4 ? `/${operation4}` : ""}`;
}
function createCustomAuthenticationClient(transport, registration) {
  const execute = async (input, retrySafety) => {
    const transactionPath = input.transactionId ? path(input.transactionId, input.operation) : "/v1/custom-auth/transactions";
    const body = { ...binding(input), ...input.body };
    const response = await transport.execute({
      body: JSON.stringify(body),
      correlationId: input.correlationId,
      headers: { "x-authless-client-id": registration.clientId },
      operation: {
        authorization: "app-credential",
        method: "POST",
        retrySafety
      },
      path: transactionPath
    });
    return response;
  };
  const validate2 = (input) => {
    for (const [key2, expected] of Object.entries(registration)) {
      if (input[key2] !== expected)
        throw new TypeError(`custom-auth binding ${key2} does not match registration`);
    }
  };
  return {
    begin: async (input) => {
      validate2(input);
      const result = await execute(input, "unsafe");
      return result.transaction;
    },
    read: async (input) => {
      validate2(input);
      const result = await execute(input, "safe");
      return result.transaction;
    },
    challengeEmail: async (input) => {
      validate2(input);
      return execute({
        ...input,
        operation: "challenge",
        body: input.email ? { email: input.email } : undefined
      }, "unsafe");
    },
    verifyEmail: async (input) => {
      validate2(input);
      return execute({ ...input, operation: "verify", body: { code: input.code } }, "unsafe");
    },
    acceptGuest: async (input) => {
      validate2(input);
      return execute({ ...input, operation: "verify" }, "unsafe");
    },
    complete: async (input) => {
      validate2(input);
      return execute({ ...input, operation: "complete" }, "unsafe");
    },
    cancel: async (input) => {
      validate2(input);
      return execute({ ...input, operation: "cancel" }, "unsafe");
    }
  };
}
// src/guest-admission.ts
import { createPublicKey, verify as verifySignature } from "node:crypto";
async function requireGuestCapability(input) {
  const principal = await input.verifier.verifySignedPrincipal(input.token);
  if (principal?.principalKind !== "anonymous")
    throw new GuestActionDeniedError("invalid_principal");
  if (principal.audience !== input.audience || principal.appId !== input.appId || principal.environmentId !== input.environmentId || principal.expiresAt <= Date.now() / 1000)
    throw new GuestActionDeniedError("authority_mismatch");
  if (!principal.capabilities.includes(input.capability))
    throw new GuestActionDeniedError("capability_denied");
  if (!await input.verifier.verifyOnlineAuthority({
    token: input.token,
    jti: principal.jti,
    subject: principal.subject,
    appId: input.appId,
    environmentId: input.environmentId
  }))
    throw new GuestActionDeniedError("authority_revoked");
  return principal;
}

class GuestActionDeniedError extends Error {
  code;
  constructor(code) {
    super(`Guest action denied: ${code}`);
    this.name = "GuestActionDeniedError";
    this.code = code;
  }
}
async function createGuestDraft(input) {
  const principal = await requireGuestCapability({
    ...input,
    capability: "app:draft"
  });
  return input.create(principal);
}
function createGuestJwtVerifier(input) {
  return {
    verifySignedPrincipal: async (token2) => {
      const [encodedHeader, encodedPayload, encodedSignature, ...remaining] = token2.split(".");
      if (!encodedHeader || !encodedPayload || !encodedSignature || remaining.length)
        return null;
      try {
        const header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
        if (header.alg !== "RS256" || !header.kid)
          return null;
        const key2 = input.jwks.find((candidate) => candidate.kid === header.kid && candidate.alg === "RS256");
        if (!key2)
          return null;
        const signingKey = createPublicKey({
          key: { kty: key2.kty, n: key2.n, e: key2.e },
          format: "jwk"
        });
        if (!verifySignature("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedPayload}`), signingKey, Buffer.from(encodedSignature, "base64url")))
          return null;
        const claims2 = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
        const audience = Array.isArray(claims2.aud) ? claims2.aud : [claims2.aud];
        if (claims2.iss !== input.issuer || !audience.includes(input.audience) || typeof claims2.exp !== "number" || claims2.exp <= Date.now() / 1000 || typeof claims2.sub !== "string" || claims2.principal_kind !== "anonymous" || typeof claims2.app_id !== "string" || typeof claims2.environment_id !== "string" || !Array.isArray(claims2.guest_capabilities) || !claims2.guest_capabilities.every((value) => typeof value === "string"))
          return null;
        return {
          principalKind: "anonymous",
          subject: claims2.sub,
          audience: input.audience,
          appId: claims2.app_id,
          environmentId: claims2.environment_id,
          capabilities: claims2.guest_capabilities,
          expiresAt: claims2.exp,
          ...typeof claims2.jti === "string" ? { jti: claims2.jti } : {}
        };
      } catch {
        return null;
      }
    },
    verifyOnlineAuthority: ({ token: token2, ...request }) => input.authority({ token: token2, ...request })
  };
}
// src/guest-admission-client.ts
function path2(input, suffix = "") {
  return `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/${input.environment}/guest-admission${suffix}`;
}
function createGuestAdmissionClient(transport) {
  return {
    get: async (input) => {
      const body = await transport.execute({
        operation: {
          authorization: "workspace",
          method: "GET",
          retrySafety: "safe"
        },
        path: path2(input),
        correlationId: input.correlationId
      });
      return body.policy;
    },
    update: async (input) => {
      const body = await transport.execute({
        operation: {
          authorization: "workspace",
          method: "PUT",
          retrySafety: "unsafe"
        },
        path: path2(input),
        correlationId: input.correlationId,
        body: JSON.stringify({
          ...input.policy,
          expectedPolicyVersion: input.policy.policyVersion
        })
      });
      return body.policy;
    },
    usage: async (input) => {
      const body = await transport.execute({
        operation: {
          authorization: "workspace",
          method: "GET",
          retrySafety: "safe"
        },
        path: path2(input, "/usage"),
        correlationId: input.correlationId
      });
      return body.usage;
    }
  };
}
// src/guest-conversion.ts
function path3(input, suffix) {
  return `/workspaces/${encodeURIComponent(input.workspaceId)}/apps/${encodeURIComponent(input.appId)}/${encodeURIComponent(input.environment)}/guest-conversion${suffix}`;
}
function assertBearer(value) {
  if (!value.startsWith("Bearer ") || value.length <= "Bearer ".length)
    throw new TypeError("authorization must be a Bearer guest access token.");
  return value;
}
function createGuestConversionClient(transport) {
  return {
    async begin(input) {
      return transport.execute({
        operation: beginGuestConversionIntentOperation,
        path: path3(input, "/intents"),
        correlationId: input.correlationId,
        headers: {
          authorization: assertBearer(input.authorization),
          dpop: input.dpop,
          origin: input.origin,
          "x-authless-browser-binding": input.browserBinding,
          "x-csrf-token": input.csrfToken
        },
        body: JSON.stringify({ requestedScopes: input.requestedScopes })
      });
    },
    async read(input) {
      return transport.execute({
        operation: {
          ...getGuestConversionIntentOperation,
          authorization: "guest"
        },
        path: path3(input, `/intents/${encodeURIComponent(input.intent)}`),
        correlationId: input.correlationId
      });
    },
    async confirm(input) {
      const body = await transport.execute({
        operation: {
          ...confirmGuestConversionOperation,
          authorization: "guest"
        },
        path: path3(input, ""),
        correlationId: input.correlationId,
        headers: {
          "x-authless-conversion-intent": input.intent,
          "idempotency-key": input.idempotencyKey
        },
        body: JSON.stringify({
          confirmation: input.confirmation,
          ...input.mergeProfile === undefined ? {} : { mergeProfile: input.mergeProfile }
        })
      });
      return body.conversion;
    }
  };
}

// src/index.ts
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
export {
  requireSameOrigin,
  requireGuestCapability,
  requireCsrf,
  normalizeBillingOccurrence2 as normalizeBillingOccurrence,
  decodeWorkspaceAccessRequest,
  decodeCustomerWorkspacePolicyDocument,
  decodeAppCustomerWorkspaceSettingValues,
  createWorkspaceCredentialClient,
  createWorkspaceClient,
  createPolicyClient,
  createOnlineSessionClient,
  createMerchantClient,
  createGuestJwtVerifier,
  createGuestDraft,
  createGuestConversionClient,
  createGuestAdmissionClient,
  createCustomAuthenticationClient,
  createCommerceClient,
  createBulkAccessClient,
  createBillingClient,
  createAuthlessTransport,
  createAuthlessServerClient,
  createAuditClient,
  createAppSessionAdapter,
  createAppProfilesClient,
  createAppMembershipClient,
  createAppCustomerWorkspacesClient,
  createAppCustomerWorkspaceMembersClient,
  createAppClient,
  createAppAccessClient,
  appSessionCookie,
  GuestActionDeniedError,
  AuthlessApiError
};

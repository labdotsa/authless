export type CustomAuthenticationMethod = (typeof customAuthenticationMethods)[number];

export declare const customAuthenticationMethods: readonly ["guest", "email_code"];

export type CustomAuthenticationMode = (typeof customAuthenticationModes)[number];

export declare const customAuthenticationModes: readonly ["backend", "public"];

export interface CustomAuthenticationTransactionResponse {
    expiresAt: string;
    id: string;
    method: CustomAuthenticationMethod;
    mode: CustomAuthenticationMode;
    principalMode: "person" | "guest";
    status: "initiated";
}

export interface AuthenticationPolicyDefinitionDto {
    appIdentity: {
        description: string;
        name: string;
        ownerContactEmail: string;
    };
    consentPurpose: string;
    correlation: {
        boundary: "app" | "workspace";
        essential: boolean;
        purpose: string;
    };
    eligibleMethods: PolicyMethodDto[];
    enrollmentMode: "administrator_approval" | "invitation_only" | "open";
    recovery: {
        verifiedEmailRequired: boolean;
    };
    requestedClaims: PolicyClaimDto[];
    session: {
        absoluteSeconds: number;
        idleSeconds: number;
    };
}

export type PolicyMethodDto = "M-01" | "M-02" | "M-04" | "M-06" | "M-08" | "M-10" | "M-12";

export type PolicyClaimDto = "email" | "email_verified" | "name" | "picture" | "preferred_username" | "workspace_subject";

export interface AuthenticationPolicyDto {
    active: {
        activatedAt: string;
        definition: AuthenticationPolicyDefinitionDto;
        version: number;
    } | null;
    comparison: {
        changed: boolean;
        claimsAdded: PolicyClaimDto[];
        correlationExpanded: boolean;
        renewedConsentRequired: boolean;
    };
    draft: AuthenticationPolicyDefinitionDto | null;
    draftVersion: number;
    environmentStatus: "active" | "draft" | "retired" | "suspended";
}

export type AppCustomerWorkspaceInvitationListResponse = {
    invitations: Array<AppCustomerWorkspaceInvitation>;
    nextCursor: string | null;
    workspaceVersion: number;
};

export type AppCustomerWorkspaceInvitation = {
    id: string;
    workspaceId: string;
    recipient: {
        kind: "email";
        maskedEmail: string;
    };
    requestedRoles: Array<AppCustomerWorkspaceRoleReference>;
    status: "pending" | "accepted" | "declined" | "revoked" | "expired";
    reservation: "none" | "pending" | "consumed" | "released";
    expiresAt: string;
    version: number;
};

export type AppCustomerWorkspaceRoleReference = {
    source: "app" | "workspace";
    key: string;
};

export type AppCustomerWorkspaceInvitationPreviewResponse = {
    invitation: AppCustomerWorkspaceInvitation;
    context: AppCustomerWorkspaceInvitationContext;
};

export type AppCustomerWorkspaceInvitationContext = {
    workspace: {
        id: string;
        name: string;
    };
    app: {
        id: string;
        name: string;
    };
    environment: "test" | "production";
    connectionId: string | null;
};

export type AppCustomerWorkspaceInvitationResponse = {
    invitation: AppCustomerWorkspaceInvitation;
    replayed?: boolean;
};

export type AppCustomerWorkspaceMemberListResponse = {
    members: Array<AppCustomerWorkspaceMember>;
    nextCursor: string | null;
    workspaceVersion: number;
    policyRevision: number;
};

export type AppCustomerWorkspaceMember = {
    id: string;
    workspaceId: string;
    status: "active" | "suspended" | "revoked";
    ownership: "owner" | "member";
    lifecycleReason: "bootstrap" | "app_authority_suspension" | "customer_suspension" | "ownership_transfer" | "customer_departure" | "customer_removal" | "privacy_revocation" | "forced_source_revocation" | "recovery_hold";
    roleAssignments: Array<AppCustomerWorkspaceRoleAssignment>;
    version: number;
    displayLabel?: string;
    isCurrentActor: boolean;
};

export type AppCustomerWorkspaceRoleAssignment = {
    membershipId: string;
    role: AppCustomerWorkspaceRoleReference;
    policyRevision: number;
    version: number;
};

export type AppCustomerWorkspaceMemberResponse = {
    member: AppCustomerWorkspaceMember;
    workspaceVersion: number;
    replayed?: boolean;
};

export type AppCustomerWorkspaceRoleCatalogueResponse = {
    actions: Array<AppCustomerWorkspaceActionDefinition>;
    appRoles: Array<AppCustomerWorkspaceRoleDefinition>;
    delegation: AppCustomerWorkspaceRoleDelegation;
    localRoles: Array<WorkspaceLocalRoleDefinition>;
    nextCursor: string | null;
    workspaceVersion: number;
    policyRevision: number;
};

export type AppCustomerWorkspaceActionDefinition = {
    key: string;
    label: string;
    revision: number;
    access?: AppActionAccess;
};

export type AppActionAccess = {
    kind: "role_only";
} | {
    kind: "requires_capabilities";
    capabilities: Array<AppActionCapability>;
};

export type AppActionCapability = {
    kind: "feature" | "meter" | "setting";
    key: string;
};

export type AppCustomerWorkspaceRoleDefinition = {
    key: string;
    label: string;
    actionKeys: Array<string>;
    revision: number;
    lifecycle: "draft" | "published" | "deprecated";
};

export type AppCustomerWorkspaceRoleDelegation = {
    enabled: boolean;
    actionKeys: Array<string>;
    roleKeys: Array<string>;
};

export type WorkspaceLocalRoleDefinition = {
    workspaceId: string;
    key: string;
    label: string;
    actionKeys: Array<string>;
    lifecycle: "published" | "deprecated";
    policyRevision: number;
    version: number;
};

export type AppCustomerWorkspaceRoleResponse = {
    role: WorkspaceLocalRoleDefinition;
    workspaceVersion: number;
    replayed?: boolean;
};

export type AppCustomerWorkspaceSeatResponse = {
    seatState: AppCustomerWorkspaceSeatState;
    workspaceVersion: number;
    policyRevision: number;
};

export type AppCustomerWorkspaceSeatState = {
    counted: number;
    reserved: number;
    effectiveLimit: AppCustomerWorkspaceLimit;
    source: "app_default" | "workspace_override" | "verified_commerce" | "app_hard_ceiling";
    limits: {
        appDefault: number;
        appHardCeiling: AppCustomerWorkspaceLimit;
        workspaceOperatingLimit: AppCustomerWorkspaceLimit | null;
        verifiedCommerceCapacity: AppCustomerWorkspaceLimit | null;
    };
    grandfatheredOverLimit: boolean;
};

export type AppCustomerWorkspaceLimit = number | {
    kind: "unlimited";
};

export type DeliveryResult = {
    invitationId: string;
    attempt: number;
    outcome: "queued" | "sent" | "retry_scheduled" | "terminal" | "replayed";
};

export type CustomerWorkspaceRolePermissionDecision = {
    kind: "role_permission";
    allowed: true;
    actionKey: string;
    roleRevision: number;
    source: "app" | "workspace";
} | {
    kind: "role_permission";
    allowed: false;
    actionKey: string;
    reason: "unknown_action" | "unknown_role" | "deprecated_role" | "role_not_assigned" | "customization_disabled" | "outside_delegation_ceiling";
    roleRevision: number;
};

export type WorkspaceCreditSnapshotResponse = {
    ok: true;
    kind: "credit_balance";
    balanceUnits: string;
    lots: Array<WorkspaceCreditLot>;
    history: Array<WorkspaceCreditHistoryEvent>;
    nextCursor: string | null;
};

export type WorkspaceCreditLot = {
    lotId: string;
    meterKey: string;
    unit: string;
    grantedUnits: string;
    allocatedUnits: string;
    adjustedUnits: string;
    remainingUnits: string;
    startsAt: string;
    expiresAt: string | null;
    source: WorkspaceCreditSource;
};

export type WorkspaceCreditSource = {
    kind: "addon_order";
    orderId: string;
    addonRevisionId: string;
    customerId: string;
    benefitIndex?: number;
    renewalProvenance?: AddonRenewalProvenance;
} | {
    kind: "paid_period";
    subscriptionId: string;
    invoiceId: string;
    planRevisionId: string;
    customerId: string;
    periodStart: string;
    periodEnd: string;
} | {
    kind: "complimentary_period";
    grantId: string;
    customerId: string;
    periodStart: string;
    periodEnd: string;
};

export type AddonRenewalProvenance = {
    invoiceRef: string;
    paymentRef: string;
    subscriptionRef: string;
    periodStart: string;
    periodEnd: string;
};

export type WorkspaceCreditHistoryEvent = {
    kind: "consumption";
    consumptionId: string;
    meterKey: string;
    unit: string;
    units: string;
    occurredAt: string;
    allocations: Array<WorkspaceCreditAllocation>;
    remainingUnits: string;
} | {
    kind: "grant";
    lotId: string;
    meterKey: string;
    unit: string;
    units: string;
    occurredAt: string;
    startsAt: string;
    expiresAt: string | null;
    source: WorkspaceCreditSource;
} | {
    kind: "adjustment";
    adjustmentId: string;
    lotId: string;
    meterKey: string;
    unit: string;
    units: string;
    occurredAt: string;
    reason: "expiry" | "refund" | "chargeback" | "cancellation" | "correction";
};

export type WorkspaceCreditAllocation = {
    lotId: string;
    units: string;
};

export type WorkspaceCreditPoolListResponse = {
    ok: true;
    kind: "credit_pools";
    pools: Array<WorkspaceCreditPool>;
    nextCursor: string | null;
};

export type WorkspaceCreditPool = {
    meterKey: string;
    unit: string;
    balanceUnits: string;
};

export type WorkspaceCreditConsumptionResponse = {
    ok: true;
    kind: "credit_consumption";
    outcome: "accepted" | "replayed";
    consumptionId: string;
    allocations: Array<WorkspaceCreditAllocation>;
    remainingUnits: string;
    occurredAt: string;
};

export type PolicyValidationField = (typeof policyValidationFields)[number];

declare const policyValidationFields: readonly ["appIdentity", "consentPurpose", "correlation", "eligibleMethods", "emailAuthentication", "enrollmentMode", "recovery", "requestedClaims", "requiredAssurance", "session"];

export type AppCustomerWorkspace = {
    id: string;
    displayName: string;
    version: number;
    lifecycle: "active" | "suspended" | "closed";
    isDefault: boolean;
    app: {
        id: string;
        name: string;
    };
    environment: {
        id: string;
        name: string;
    };
    membership: {
        ownership: "owner" | "member";
        status: "active" | "suspended" | "revoked";
    };
    createdAt: string;
    updatedAt: string;
};

export type AppCustomerWorkspaceConfigurationEnvelope = {
    configuration: AppCustomerWorkspaceConfiguration;
    replayed?: boolean;
};

export type AppCustomerWorkspaceConfiguration = {
    workspaceId: string;
    workspaceVersion: number;
    policyRevision: number;
    grandfatheredOverLimit: boolean;
    counts: {
        total: number;
        owned: number;
        seats: number;
    };
    limits: {
        total: AppCustomerWorkspaceLimit;
        owned: AppCustomerWorkspaceLimit;
        seats: AppCustomerWorkspaceLimit;
    };
    definitions: Array<AppCustomerWorkspaceSettingDefinition>;
    overrides: AppCustomerWorkspaceSettingValues;
    values: Record<string, AppCustomerWorkspaceEffectiveSetting>;
};

export type AppCustomerWorkspaceSettingDefinition = {
    key: string;
    scope: "app" | "workspace";
    overridePolicy: "fixed" | "workspace_override";
    revision: number;
    kind: "string";
    defaultValue: string;
    constraints?: {
        minLength?: number;
        maxLength?: number;
    };
} | {
    key: string;
    scope: "app" | "workspace";
    overridePolicy: "fixed" | "workspace_override";
    revision: number;
    kind: "integer";
    defaultValue: number;
    constraints?: {
        min?: number;
        max?: number;
    };
} | {
    key: string;
    scope: "app" | "workspace";
    overridePolicy: "fixed" | "workspace_override";
    revision: number;
    kind: "number";
    defaultValue: number;
    constraints?: {
        min?: number;
        max?: number;
    };
} | {
    key: string;
    scope: "app" | "workspace";
    overridePolicy: "fixed" | "workspace_override";
    revision: number;
    kind: "boolean";
    defaultValue: boolean;
} | {
    key: string;
    scope: "app" | "workspace";
    overridePolicy: "fixed" | "workspace_override";
    revision: number;
    kind: "enum";
    defaultValue: string;
    values: Array<string>;
};

export type AppCustomerWorkspaceSettingValues = Record<string, AppCustomerWorkspaceSettingValue>;

export type AppCustomerWorkspaceSettingValue = string | number | boolean;

export type AppCustomerWorkspaceEffectiveSetting = {
    value: AppCustomerWorkspaceSettingValue;
    source: "app_default" | "plan" | "workspace_override";
    revision: number;
    ceiling: number | null;
};

export type AppCustomerWorkspaceEnvelope = {
    workspace: AppCustomerWorkspace;
    replayed?: boolean;
};

export type AppCustomerWorkspaceListEnvelope = {
    workspaces: Array<AppCustomerWorkspace>;
    nextCursor?: string | null;
    environments?: Array<AppCustomerWorkspaceEnvironmentContext>;
};

export type AppCustomerWorkspaceEnvironmentContext = {
    id: string;
    name: string;
    status: "active" | "suspended" | "retired";
    workspaceCreation: {
        allowed: boolean;
        total: number;
        owned: number;
        totalLimit: AppCustomerWorkspaceLimit;
        ownedLimit: AppCustomerWorkspaceLimit;
        policyRevision: number;
    };
};

export type CreateAppCustomerWorkspaceRequest = {
    environmentId: string;
    displayName: string;
    expectedPolicyRevision?: number;
};

export type CreateExternalAppCustomerWorkspaceRequest = {
    displayName: string;
    expectedPolicyRevision?: number;
};

export type CustomerWorkspacePolicyDocument = {
    workspaceCounts: {
        totalPerProfile: AppCustomerWorkspaceLimit;
        ownedPerProfile: AppCustomerWorkspaceLimit;
    };
    seats: {
        defaultSeats: number;
        hardCeiling: AppCustomerWorkspaceLimit;
        invitationSeatPolicy: "reserve_on_pending" | "reserve_on_acceptance";
        suspendedSeatBehavior?: "retain" | "release";
    };
    settingDefinitions: Array<AppCustomerWorkspaceSettingDefinition>;
    settingDefaults: AppCustomerWorkspaceSettingValues;
    actions?: Array<AppCustomerWorkspaceActionDefinition>;
    roles?: Array<AppCustomerWorkspaceRoleDefinition>;
    delegation?: AppCustomerWorkspaceRoleDelegation;
};

export type CustomerWorkspacePolicyEnvelope = {
    policy: CustomerWorkspacePolicyHead;
    replayed?: boolean;
};

export type CustomerWorkspacePolicyHead = {
    draftVersion: number;
    activeRevision: number;
    draft: CustomerWorkspacePolicyDocument;
    published: {
        revision: number;
        policy: CustomerWorkspacePolicyDocument;
        publishedAt: string | null;
    };
};

export declare function decodeAppCustomerWorkspaceSettingValues(value: unknown): {
    ok: true;
    value: AppCustomerWorkspaceSettingValues;
} | {
    ok: false;
    error: "invalid_request";
};

export declare function decodeCustomerWorkspacePolicyDocument(value: unknown): {
    ok: true;
    value: CustomerWorkspacePolicyDocument;
} | {
    ok: false;
    error: "invalid_request";
};

export declare function decodeWorkspaceAccessRequest(value: unknown): {
    ok: true;
    value: WorkspaceAccessRequest;
} | {
    ok: false;
    error: "invalid_request";
};

export type WorkspaceAccessRequest = {
    actionKey: string;
    featureKey?: string;
    meterKey?: string;
    requestedUnits?: number;
    expectedRevision?: WorkspaceAccessRevision;
};

export type WorkspaceAccessRevision = {
    membership: number;
    role: number;
    entitlement: number;
    configuration: number;
};

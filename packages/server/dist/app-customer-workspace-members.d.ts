import { type AppCustomerWorkspaceInvitationListResponse, type AppCustomerWorkspaceInvitationPreviewResponse, type AppCustomerWorkspaceInvitationResponse, type AppCustomerWorkspaceMemberListResponse, type AppCustomerWorkspaceMemberResponse, type AppCustomerWorkspaceRoleCatalogueResponse, type AppCustomerWorkspaceRoleResponse, type AppCustomerWorkspaceSeatResponse } from "./contracts.js";
import type { AppCustomerWorkspaceEnvironment } from "./app-customer-workspaces.js";
import * as generated from "./generated.js";
import type { AuthlessTransport } from "./transport.js";
type Common = {
    correlationId: string;
};
export type AppCustomerWorkspaceMembersPath = Common & {
    connectionId: string;
    customerWorkspaceId: string;
};
export type AppCustomerWorkspaceMembersAppSessionPath = Common & {
    workspaceId: string;
    appId: string;
    environment: AppCustomerWorkspaceEnvironment;
    customerWorkspaceId: string;
    sessionReference: string;
};
export type AppCustomerWorkspaceInvitationRecipientPath = Common & {
    invitationId: string;
    token: string;
};
export type AppCustomerWorkspaceExternalInvitationRecipientPath = Common & {
    workspaceId: string;
    appId: string;
    environment: AppCustomerWorkspaceEnvironment;
    invitationId: string;
    sessionReference: string;
    token: string;
};
type Page = {
    cursor?: string;
    limit?: number;
};
type Versioned = {
    expectedVersion: number;
    idempotencyKey: string;
};
type PolicyVersioned = Versioned & {
    expectedPolicyRevision: number;
};
type ResumeVersioned = Versioned & {
    expectedPolicyRevision: number;
};
type RoleUpdateVersioned = PolicyVersioned & {
    expectedWorkspaceVersion: number;
};
type InvitationVersioned = {
    expectedInvitationVersion: number;
    idempotencyKey: string;
};
type RoleReference = {
    source: "app" | "workspace";
    key: string;
};
type Member = AppCustomerWorkspaceMemberResponse;
type Invitation = AppCustomerWorkspaceInvitationResponse;
type InvitationPreview = AppCustomerWorkspaceInvitationPreviewResponse;
type DeliveryResult = import("./contracts.js").DeliveryResult;
type SeatState = AppCustomerWorkspaceSeatResponse;
type PermissionDecision = import("./contracts.js").CustomerWorkspaceRolePermissionDecision;
type WorkspaceAccessRequest = generated.WorkspaceAccessRequest;
type WorkspaceAccessDecision = generated.WorkspaceAccessDecision;
export interface AppCustomerWorkspaceMembersClient {
    getWorkspaceCredits?(input: AppCustomerWorkspaceMembersPath & Page & {
        customerId: string;
        meterKey: string;
        unit: string;
    }): Promise<import("./contracts.js").WorkspaceCreditSnapshotResponse>;
    listWorkspaceCreditPools?(input: AppCustomerWorkspaceMembersPath & Page & {
        customerId: string;
    }): Promise<import("./contracts.js").WorkspaceCreditPoolListResponse>;
    consumeWorkspaceCredits?(input: AppCustomerWorkspaceMembersPath & {
        customerId: string;
        meterKey: string;
        unit: string;
        actionKey: string;
        units: number;
        idempotencyKey: string;
    }): Promise<import("./contracts.js").WorkspaceCreditConsumptionResponse>;
    listMembers(input: AppCustomerWorkspaceMembersPath & Page): Promise<AppCustomerWorkspaceMemberListResponse>;
    listInvitations(input: AppCustomerWorkspaceMembersPath & Page): Promise<AppCustomerWorkspaceInvitationListResponse>;
    invite(input: AppCustomerWorkspaceMembersPath & {
        recipientEmail: string;
        requestedRoles: RoleReference[];
        expiresAt: string;
        expectedPolicyRevision: number;
        locale?: "en" | "ar";
    } & {
        idempotencyKey: string;
    }): Promise<Invitation>;
    revokeInvitation(input: AppCustomerWorkspaceMembersPath & {
        invitationId: string;
    } & InvitationVersioned): Promise<Invitation>;
    resendInvitation(input: AppCustomerWorkspaceMembersPath & {
        invitationId: string;
    } & InvitationVersioned): Promise<Invitation>;
    retryInvitationDelivery(input: AppCustomerWorkspaceMembersPath & {
        invitationId: string;
        deliveryAttempt: number;
    } & InvitationVersioned): Promise<DeliveryResult>;
    listRoleDefinitions(input: AppCustomerWorkspaceMembersPath & Page): Promise<AppCustomerWorkspaceRoleCatalogueResponse>;
    assignRoles(input: AppCustomerWorkspaceMembersPath & {
        membershipId: string;
        roles: RoleReference[];
    } & PolicyVersioned): Promise<Member>;
    removeRoles(input: AppCustomerWorkspaceMembersPath & {
        membershipId: string;
        roles: RoleReference[];
    } & PolicyVersioned): Promise<Member>;
    suspendMember(input: AppCustomerWorkspaceMembersPath & {
        membershipId: string;
    } & Versioned & {
        expectedPolicyRevision?: number;
    }): Promise<Member>;
    resumeMember(input: AppCustomerWorkspaceMembersPath & {
        membershipId: string;
    } & ResumeVersioned): Promise<Member>;
    removeMember(input: AppCustomerWorkspaceMembersPath & {
        membershipId: string;
    } & Versioned & {
        expectedPolicyRevision?: number;
    }): Promise<Member>;
    leaveWorkspace(input: AppCustomerWorkspaceMembersPath & Versioned): Promise<Member>;
    transferOwnership(input: AppCustomerWorkspaceMembersPath & {
        targetMembershipId: string;
        expectedTargetMembershipVersion: number;
    } & Versioned): Promise<Member>;
    getSeatState(input: AppCustomerWorkspaceMembersPath): Promise<SeatState>;
    updateOperatingLimit(input: AppCustomerWorkspaceMembersPath & {
        limit: number | null;
    } & PolicyVersioned): Promise<SeatState>;
    evaluateRolePermission(input: AppCustomerWorkspaceMembersPath & {
        actionKey: string;
    }): Promise<PermissionDecision>;
    evaluateWorkspaceAccess(input: AppCustomerWorkspaceMembersPath & WorkspaceAccessRequest): Promise<WorkspaceAccessDecision>;
    getInvitation(input: AppCustomerWorkspaceInvitationRecipientPath): Promise<InvitationPreview>;
    acceptInvitation(input: AppCustomerWorkspaceInvitationRecipientPath & InvitationVersioned): Promise<Member>;
    declineInvitation(input: AppCustomerWorkspaceInvitationRecipientPath & InvitationVersioned): Promise<Invitation>;
    createRoleDefinition(input: AppCustomerWorkspaceMembersPath & {
        key: string;
        label: string;
        actionKeys: string[];
    } & PolicyVersioned): Promise<AppCustomerWorkspaceRoleResponse>;
    updateRoleDefinition(input: AppCustomerWorkspaceMembersPath & {
        roleKey: string;
        label: string;
        actionKeys: string[];
    } & RoleUpdateVersioned): Promise<AppCustomerWorkspaceRoleResponse>;
    deprecateRoleDefinition(input: AppCustomerWorkspaceMembersPath & {
        roleKey: string;
        label: string;
        actionKeys: string[];
    } & RoleUpdateVersioned): Promise<AppCustomerWorkspaceRoleResponse>;
}
type ExternalInput<I> = I extends AppCustomerWorkspaceInvitationRecipientPath ? AppCustomerWorkspaceExternalInvitationRecipientPath & Omit<I, keyof AppCustomerWorkspaceInvitationRecipientPath> : I extends AppCustomerWorkspaceMembersPath ? AppCustomerWorkspaceMembersAppSessionPath & Omit<I, keyof AppCustomerWorkspaceMembersPath> : I;
type ExternalMethod<T> = T extends (input: infer I, ...rest: infer R) => infer O ? (input: ExternalInput<I>, ...rest: R) => O : T;
export type AppCustomerWorkspaceMembersAppSessionClient = {
    [K in keyof AppCustomerWorkspaceMembersClient]: ExternalMethod<AppCustomerWorkspaceMembersClient[K]>;
};
export declare function createAppCustomerWorkspaceMembersClient(transport: AuthlessTransport, external: false): AppCustomerWorkspaceMembersClient;
export declare function createAppCustomerWorkspaceMembersClient(transport: AuthlessTransport, external: true): AppCustomerWorkspaceMembersAppSessionClient;
export {};

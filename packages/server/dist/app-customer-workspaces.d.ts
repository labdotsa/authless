import type { AppCustomerWorkspace, AppCustomerWorkspaceConfigurationEnvelope, AppCustomerWorkspaceEnvelope, AppCustomerWorkspaceListEnvelope, CreateAppCustomerWorkspaceRequest, CreateExternalAppCustomerWorkspaceRequest, CustomerWorkspacePolicyDocument, CustomerWorkspacePolicyEnvelope } from "./contracts.js";
import type { AppEnvironment } from "./generated.js";
import { type AppCustomerWorkspaceMembersAppSessionClient, type AppCustomerWorkspaceMembersClient } from "./app-customer-workspace-members.js";
import type { AuthlessTransport } from "./transport.js";
export type { AppCustomerWorkspace };
export type AppCustomerWorkspaceEnvironment = AppEnvironment["kind"];
export type AppCustomerWorkspaceConnectionPath = {
    connectionId: string;
    correlationId: string;
};
export type AppCustomerWorkspaceAppSessionPath = {
    workspaceId: string;
    appId: string;
    environment: AppCustomerWorkspaceEnvironment;
    sessionReference: string;
    correlationId: string;
};
export type AppCustomerWorkspaceOwnerPath = {
    workspaceId: string;
    appId: string;
    environment: AppCustomerWorkspaceEnvironment;
    correlationId: string;
};
export type AppCustomerWorkspacePage = AppCustomerWorkspaceListEnvelope & Required<Pick<AppCustomerWorkspaceListEnvelope, "nextCursor" | "environments">>;
export type AppCustomerWorkspaceConfiguration = AppCustomerWorkspaceConfigurationEnvelope["configuration"];
export type AppCustomerWorkspacePolicy = CustomerWorkspacePolicyDocument;
export type CreateAppCustomerWorkspaceInput = AppCustomerWorkspaceConnectionPath & CreateAppCustomerWorkspaceRequest & {
    idempotencyKey: string;
};
export type CreateAppSessionCustomerWorkspaceInput = AppCustomerWorkspaceAppSessionPath & Omit<CreateExternalAppCustomerWorkspaceRequest, "environmentId"> & {
    idempotencyKey: string;
};
export interface AppCustomerWorkspaceAppSessionClient {
    list(input: AppCustomerWorkspaceAppSessionPath & {
        cursor?: string;
        limit?: number;
    }): Promise<readonly AppCustomerWorkspace[]>;
    listPage(input: AppCustomerWorkspaceAppSessionPath & {
        cursor?: string;
        limit?: number;
    }): Promise<AppCustomerWorkspacePage>;
    create(input: CreateAppSessionCustomerWorkspaceInput): Promise<AppCustomerWorkspaceEnvelope>;
    get(input: AppCustomerWorkspaceAppSessionPath & {
        customerWorkspaceId: string;
    }): Promise<AppCustomerWorkspace>;
    rename(input: AppCustomerWorkspaceAppSessionPath & {
        customerWorkspaceId: string;
        displayName: string;
        expectedVersion: number;
        idempotencyKey: string;
    }): Promise<AppCustomerWorkspaceEnvelope>;
    getConfiguration(input: AppCustomerWorkspaceAppSessionPath & {
        customerWorkspaceId: string;
    }): Promise<AppCustomerWorkspaceConfigurationEnvelope>;
    updateConfiguration(input: AppCustomerWorkspaceAppSessionPath & {
        customerWorkspaceId: string;
        overrides: Record<string, string | number | boolean>;
        expectedVersion: number;
        expectedPolicyRevision: number;
        idempotencyKey: string;
    }): Promise<AppCustomerWorkspaceConfigurationEnvelope>;
    members: AppCustomerWorkspaceMembersAppSessionClient;
}
export interface AppCustomerWorkspaceClient {
    list(input: AppCustomerWorkspaceConnectionPath): Promise<readonly AppCustomerWorkspace[]>;
    listPage(input: AppCustomerWorkspaceConnectionPath & {
        cursor?: string;
        limit?: number;
        environmentId?: string;
    }): Promise<AppCustomerWorkspacePage>;
    create(input: CreateAppCustomerWorkspaceInput): Promise<AppCustomerWorkspaceEnvelope>;
    get(input: AppCustomerWorkspaceConnectionPath & {
        customerWorkspaceId: string;
    }): Promise<AppCustomerWorkspace>;
    rename(input: AppCustomerWorkspaceConnectionPath & {
        customerWorkspaceId: string;
        displayName: string;
        expectedVersion: number;
        idempotencyKey: string;
    }): Promise<AppCustomerWorkspaceEnvelope>;
    getConfiguration(input: AppCustomerWorkspaceConnectionPath & {
        customerWorkspaceId: string;
    }): Promise<AppCustomerWorkspaceConfigurationEnvelope>;
    updateConfiguration(input: AppCustomerWorkspaceConnectionPath & {
        customerWorkspaceId: string;
        overrides: Record<string, string | number | boolean>;
        expectedVersion: number;
        expectedPolicyRevision: number;
        idempotencyKey: string;
    }): Promise<AppCustomerWorkspaceConfigurationEnvelope>;
    getPolicy(input: AppCustomerWorkspaceOwnerPath): Promise<CustomerWorkspacePolicyEnvelope>;
    updatePolicyDraft(input: AppCustomerWorkspaceOwnerPath & {
        policy: CustomerWorkspacePolicyDocument;
        expectedVersion: number;
        idempotencyKey: string;
    }): Promise<CustomerWorkspacePolicyEnvelope>;
    publishPolicy(input: AppCustomerWorkspaceOwnerPath & {
        expectedVersion: number;
        idempotencyKey: string;
    }): Promise<CustomerWorkspacePolicyEnvelope>;
    appSession: AppCustomerWorkspaceAppSessionClient;
    members: AppCustomerWorkspaceMembersClient;
}
export type AppCustomerWorkspacesClient = AppCustomerWorkspaceClient;
export declare function createAppCustomerWorkspacesClient(transport: AuthlessTransport): AppCustomerWorkspaceClient;

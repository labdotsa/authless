import type { WorkspaceMerchantProfileEnvelope } from "./generated.js";
import type { AuthlessTransport } from "./transport.js";
export type WorkspaceMerchantProfile = WorkspaceMerchantProfileEnvelope["data"];
export interface MerchantClient {
    get(input: {
        correlationId: string;
        workspaceId: string;
    }): Promise<WorkspaceMerchantProfile>;
    save(input: {
        correlationId: string;
        workspaceId: string;
        legalName: string;
        country: string;
    }): Promise<WorkspaceMerchantProfile>;
}
export declare function createMerchantClient(transport: AuthlessTransport): MerchantClient;

import type { AcceptPersonalCommerceQuoteRequest, AppCommerceAddonRecordEnvelope, AppCommerceAddonRevisionEnvelope, AppCommerceCatalogEnvelope, AppCommerceCommandEnvelope, AppCommerceContextChoicesEnvelope, AppCommerceContextSelection, AppCommerceEntitlementListEnvelope, AppCommerceInvoiceListEnvelope, AppCommerceMeterEnvelope, AppCommercePlan, AppCommercePlanListEnvelope, AppCommercePlanRevisionEnvelope, AppCommercePublisherAccountingEnvelope, AppCommerceQuoteEnvelope, AppCommerceReconciliationListEnvelope, AppCommerceRefundResultEnvelope, AppCommerceReversalAllocation, AppCommerceReversalCandidatesEnvelope, AppCommerceReversalResolutionEnvelope, AppCommerceSubscriptionListEnvelope, ChangePersonalCommerceSubscriptionRequest, CompletePersonalCommerceAddonOrderCheckoutRequest, CreateAppCommerceAddonDraftRequest, CreateAppCommerceAddonRequest, CreateAppCommerceFeatureRequest, CreateAppCommerceMeterRequest, CreateAppCommercePlanRequest, CreatePersonalCommerceAddonOrderCheckoutRequest, CreatePersonalCommerceAddonOrderRequest, CreatePersonalCommerceCheckoutRequest, CreatePersonalCommercePortalSessionRequest, CreatePersonalCommerceQuoteRequest, PersonalCommerceAddonOrderCancellationEnvelope, PersonalCommerceAddonOrderCheckoutEnvelope, PersonalCommerceAddonOrderCompletionEnvelope, PersonalCommerceAddonOrderEnvelope, PersonalCommerceAddonOrderListEnvelope, PersonalCommerceCreditPoolListEnvelope, PersonalCommerceCreditSnapshotEnvelope, PlanFeatureValueKind, RecordAppCommerceUsageRequest, RequestAppCommerceRefundRequest, UpdateAppCommerceAddonDraftRequest, UpdateAppCommercePlanRequest } from "./generated.js";
import type { AuthlessTransport } from "./transport.js";
export type CommerceEnvironment = "test" | "production";
export interface AppCommercePathInput {
    appId: string;
    environment: CommerceEnvironment;
    workspaceId: string;
}
export interface ListPersonalCommerceInput {
    appId?: string;
    environment?: string;
    correlationId: string;
    cursor?: string;
    limit?: number;
    customerWorkspaceId?: string;
    payerKind?: "personal" | "workspace";
    payerCustomerId?: string;
    purpose?: "workspace" | "retained_billing";
}
export interface RequestPersonalRefundInput {
    invoiceId: string;
    subscriptionId: string;
    amountMinor: number;
    currency: string;
    commerceContext?: AppCommerceContextSelection;
    correlationId: string;
    idempotencyKey: string;
}
export type ListPersonalAddonOrdersInput = {
    appId?: string;
    environment?: string;
    correlationId: string;
    cursor?: string;
    limit?: number;
} & ({
    purpose?: "workspace";
    customerWorkspaceId?: string;
    payerKind?: "personal" | "workspace";
    payerCustomerId?: string;
} | {
    purpose: "retained_billing";
    customerWorkspaceId?: never;
    payerKind?: "personal";
    payerCustomerId: string;
});
export interface CancelPersonalAddonOrderInput {
    orderId: string;
    correlationId: string;
    idempotencyKey: string;
    commerceContext?: AppCommerceContextSelection;
    atPeriodEnd?: boolean;
}
export interface RequestAppCommerceAddonRefundInput extends AppCommercePathInput {
    orderId: string;
    amountMinor: number;
    currency: string;
    correlationId: string;
    idempotencyKey: string;
}
export interface RequestAppCommercePlanPurchaseRefundInput extends AppCommercePathInput {
    purchaseId: string;
    amountMinor: number;
    currency: string;
    correlationId: string;
    idempotencyKey: string;
}
export interface ListAppCommerceReversalReconciliationsInput extends AppCommercePathInput {
    correlationId: string;
}
export interface GetAppCommerceReversalCandidatesInput extends AppCommercePathInput {
    decisionKey: string;
    correlationId: string;
}
export interface ResolveAppCommerceReversalReconciliationInput extends AppCommercePathInput {
    decisionKey: string;
    allocations: AppCommerceReversalAllocation[];
    correlationId: string;
    idempotencyKey: string;
}
export interface ListPersonalCommerceCreditsInput {
    appId?: string;
    environment?: string;
    correlationId: string;
    cursor?: string;
    pageSize?: number;
    customerWorkspaceId?: string;
    payerKind?: "personal" | "workspace";
    payerCustomerId?: string;
    meterKey: string;
    unit: string;
}
export type ListPersonalCommerceCreditPoolsInput = Omit<ListPersonalCommerceCreditsInput, "meterKey" | "unit">;
export interface ListPersonalCommerceContextChoicesInput {
    appId?: string;
    environment?: string;
    correlationId: string;
    cursor?: string;
    limit?: number;
    purpose?: "purchase" | "billing";
}
export type CreateAppCommercePlanInput = AppCommercePathInput & CreateAppCommercePlanRequest & {
    correlationId: string;
    idempotencyKey: string;
};
export type UpdateAppCommercePlanInput = AppCommercePathInput & {
    correlationId: string;
    idempotencyKey: string;
    planId: string;
    expectedRevision: number;
    body: WithoutExpectedRevision<UpdateAppCommercePlanRequest>;
};
export type RetireAppCommercePlanInput = AppCommercePathInput & {
    correlationId: string;
    idempotencyKey: string;
    planId: string;
    expectedRevision: number;
};
export interface CreateAppCommerceCatalogInput {
    appId: string;
    environment: CommerceEnvironment;
    workspaceId: string;
    name: string;
    defaultCurrency: string;
    correlationId: string;
    idempotencyKey: string;
}
export interface CreateAppCommerceFeatureInput extends AppCommercePathInput, CreateAppCommerceFeatureRequest {
    correlationId: string;
    idempotencyKey: string;
    valueKind?: PlanFeatureValueKind;
}
export type CreateAppCommerceAddonInput = AppCommercePathInput & CreateAppCommerceAddonRequest & {
    correlationId: string;
    idempotencyKey: string;
};
export type CreateAppCommerceAddonDraftInput = AppCommercePathInput & CreateAppCommerceAddonDraftRequest & {
    correlationId: string;
    idempotencyKey: string;
};
type WithoutExpectedRevision<T> = T extends object ? Omit<T, "expectedRevision"> : never;
export type UpdateAppCommerceAddonDraftInput = AppCommercePathInput & {
    correlationId: string;
    idempotencyKey: string;
    addonId: string;
    expectedRevision: number;
    body: WithoutExpectedRevision<UpdateAppCommerceAddonDraftRequest>;
};
export type AppCommerceAddonRevisionCommandInput = AppCommercePathInput & {
    correlationId: string;
    idempotencyKey: string;
    addonId: string;
    expectedRevision: number;
};
export interface CreateAppCommerceMeterInput extends AppCommercePathInput, CreateAppCommerceMeterRequest {
    correlationId: string;
    idempotencyKey: string;
}
export interface RecordAppCommerceUsageInput extends AppCommercePathInput, RecordAppCommerceUsageRequest {
    correlationId: string;
    customerRef: string;
    idempotencyKey: string;
}
export interface RequestAppCommerceRefundInput extends AppCommercePathInput, RequestAppCommerceRefundRequest {
    correlationId: string;
    idempotencyKey: string;
    invoiceId: string;
}
export interface GetAppCommerceEntitlementsInput extends AppCommercePathInput {
    correlationId: string;
    customerRef: string;
}
export interface CreatePersonalCommerceCheckoutInput extends CreatePersonalCommerceCheckoutRequest {
    correlationId: string;
    idempotencyKey: string;
    commerceContext?: AppCommerceContextSelection;
}
export interface CreatePersonalCommerceAddonOrderInput extends CreatePersonalCommerceAddonOrderRequest {
    correlationId: string;
    idempotencyKey: string;
    commerceContext: AppCommerceContextSelection;
}
export interface GetPersonalCommerceAddonOrderInput {
    orderId: string;
    appId: string;
    environment?: string;
    customerWorkspaceId: string;
    payerKind: "personal" | "workspace";
    payerCustomerId?: string;
    correlationId: string;
}
export interface CreatePersonalCommerceAddonOrderCheckoutInput extends CreatePersonalCommerceAddonOrderCheckoutRequest {
    orderId: string;
    correlationId: string;
    idempotencyKey: string;
    commerceContext: AppCommerceContextSelection;
}
export interface CompletePersonalCommerceAddonOrderCheckoutInput extends CompletePersonalCommerceAddonOrderCheckoutRequest {
    orderId: string;
    correlationId: string;
    idempotencyKey: string;
    commerceContext: AppCommerceContextSelection;
}
export interface CreatePersonalCommerceQuoteInput extends CreatePersonalCommerceQuoteRequest {
    correlationId: string;
    idempotencyKey: string;
    commerceContext?: AppCommerceContextSelection;
}
export interface AcceptPersonalCommerceQuoteInput extends AcceptPersonalCommerceQuoteRequest {
    correlationId: string;
    idempotencyKey: string;
    quoteId: string;
    commerceContext?: AppCommerceContextSelection;
}
export interface ChangePersonalCommerceSubscriptionInput extends ChangePersonalCommerceSubscriptionRequest {
    correlationId: string;
    idempotencyKey: string;
    subscriptionRef: string;
    commerceContext?: AppCommerceContextSelection;
}
export interface CreatePersonalCommercePortalSessionInput extends CreatePersonalCommercePortalSessionRequest {
    correlationId: string;
    commerceContext?: AppCommerceContextSelection;
}
export interface CommerceClient {
    createCatalog(input: CreateAppCommerceCatalogInput): Promise<AppCommerceCommandEnvelope>;
    getAppView(input: {
        appId: string;
        correlationId: string;
        workspaceId: string;
    }): Promise<Record<string, unknown>>;
    getAppEnvironmentView(input: AppCommercePathInput & {
        correlationId: string;
    }): Promise<Record<string, unknown>>;
    simulateMockRenewal(input: {
        appId: string;
        correlationId: string;
        idempotencyKey: string;
        workspaceId: string;
    }): Promise<AppCommerceCommandEnvelope>;
    createPlan(input: CreateAppCommercePlanInput): Promise<AppCommercePlan>;
    updatePlan(input: UpdateAppCommercePlanInput): Promise<AppCommercePlanRevisionEnvelope>;
    retirePlan(input: RetireAppCommercePlanInput): Promise<AppCommercePlanRevisionEnvelope>;
    createFeature(input: CreateAppCommerceFeatureInput): Promise<AppCommerceCommandEnvelope>;
    createAddon(input: CreateAppCommerceAddonInput): Promise<AppCommerceCommandEnvelope>;
    createAddonDraft(input: CreateAppCommerceAddonDraftInput): Promise<AppCommerceAddonRecordEnvelope>;
    updateAddonDraft(input: UpdateAppCommerceAddonDraftInput): Promise<AppCommerceAddonRevisionEnvelope>;
    publishAddonRevision(input: AppCommerceAddonRevisionCommandInput): Promise<AppCommerceAddonRevisionEnvelope>;
    retireAddonRevision(input: AppCommerceAddonRevisionCommandInput): Promise<AppCommerceAddonRevisionEnvelope>;
    createMeter(input: CreateAppCommerceMeterInput): Promise<AppCommerceMeterEnvelope>;
    publishPlan(input: AppCommercePathInput & {
        correlationId: string;
        idempotencyKey: string;
        planId: string;
        expectedRevision?: number;
    }): Promise<AppCommerceCommandEnvelope>;
    getPublisherAccounting(input: AppCommercePathInput & {
        correlationId: string;
    }): Promise<AppCommercePublisherAccountingEnvelope>;
    releasePublisherReserves(input: AppCommercePathInput & {
        correlationId: string;
        idempotencyKey: string;
    }): Promise<AppCommerceCommandEnvelope>;
    createSettlement(input: AppCommercePathInput & {
        correlationId: string;
        idempotencyKey: string;
    }): Promise<AppCommerceCommandEnvelope>;
    simulatePayout(input: AppCommercePathInput & {
        correlationId: string;
        idempotencyKey: string;
        settlementId: string;
    }): Promise<AppCommerceCommandEnvelope>;
    recordUsage(input: RecordAppCommerceUsageInput): Promise<AppCommerceCommandEnvelope>;
    requestRefund(input: RequestAppCommerceRefundInput): Promise<AppCommerceCommandEnvelope>;
    listCatalog(input: {
        appId: string;
        correlationId: string;
        environment?: string;
    }): Promise<AppCommerceCatalogEnvelope>;
    getEntitlements(input: GetAppCommerceEntitlementsInput): Promise<AppCommerceEntitlementListEnvelope>;
    listPlans(input: AppCommercePathInput & {
        correlationId: string;
    }): Promise<AppCommercePlanListEnvelope>;
    listSubscriptions(input: ListPersonalCommerceInput): Promise<AppCommerceSubscriptionListEnvelope>;
    listAddonOrders(input: ListPersonalAddonOrdersInput): Promise<PersonalCommerceAddonOrderListEnvelope>;
    cancelAddonOrder(input: CancelPersonalAddonOrderInput): Promise<PersonalCommerceAddonOrderCancellationEnvelope>;
    requestAddonRefund(input: RequestAppCommerceAddonRefundInput): Promise<AppCommerceRefundResultEnvelope>;
    requestPlanPurchaseRefund(input: RequestAppCommercePlanPurchaseRefundInput): Promise<AppCommerceRefundResultEnvelope>;
    listReversalReconciliations(input: ListAppCommerceReversalReconciliationsInput): Promise<AppCommerceReconciliationListEnvelope>;
    getReversalCandidates(input: GetAppCommerceReversalCandidatesInput): Promise<AppCommerceReversalCandidatesEnvelope>;
    resolveReversalReconciliation(input: ResolveAppCommerceReversalReconciliationInput): Promise<AppCommerceReversalResolutionEnvelope>;
    getCredits(input: ListPersonalCommerceCreditsInput): Promise<PersonalCommerceCreditSnapshotEnvelope>;
    listCreditPools(input: ListPersonalCommerceCreditPoolsInput): Promise<PersonalCommerceCreditPoolListEnvelope>;
    listContextChoices(input: ListPersonalCommerceContextChoicesInput): Promise<AppCommerceContextChoicesEnvelope>;
    createCheckout(input: CreatePersonalCommerceCheckoutInput): Promise<AppCommerceCommandEnvelope>;
    createAddonOrder(input: CreatePersonalCommerceAddonOrderInput): Promise<PersonalCommerceAddonOrderEnvelope>;
    getAddonOrder(input: GetPersonalCommerceAddonOrderInput): Promise<PersonalCommerceAddonOrderEnvelope>;
    createAddonOrderCheckout(input: CreatePersonalCommerceAddonOrderCheckoutInput): Promise<PersonalCommerceAddonOrderCheckoutEnvelope>;
    completeAddonOrderCheckout(input: CompletePersonalCommerceAddonOrderCheckoutInput): Promise<PersonalCommerceAddonOrderCompletionEnvelope>;
    createQuote(input: CreatePersonalCommerceQuoteInput): Promise<AppCommerceQuoteEnvelope>;
    acceptQuote(input: AcceptPersonalCommerceQuoteInput): Promise<AppCommerceQuoteEnvelope>;
    completeCheckout(input: {
        checkoutRef: string;
        correlationId: string;
        idempotencyKey: string;
    }): Promise<AppCommerceCommandEnvelope>;
    changeSubscription(input: ChangePersonalCommerceSubscriptionInput): Promise<AppCommerceCommandEnvelope>;
    cancelSubscription(input: {
        correlationId: string;
        idempotencyKey: string;
        subscriptionRef: string;
        commerceContext?: AppCommerceContextSelection;
        retainedCustomerId?: string;
    }): Promise<AppCommerceCommandEnvelope>;
    resumeSubscription(input: {
        correlationId: string;
        idempotencyKey: string;
        subscriptionRef: string;
        commerceContext?: AppCommerceContextSelection;
    }): Promise<AppCommerceCommandEnvelope>;
    listInvoices(input: ListPersonalCommerceInput & {
        subscriptionId?: string;
    }): Promise<AppCommerceInvoiceListEnvelope>;
    requestPersonalRefund(input: RequestPersonalRefundInput): Promise<AppCommerceCommandEnvelope>;
    createPortalSession(input: CreatePersonalCommercePortalSessionInput): Promise<AppCommerceCommandEnvelope>;
}
export declare function normalizeBillingOccurrence(input: {
    occurrence?: unknown;
    interval?: unknown;
}): number;
export declare function createCommerceClient(transport: AuthlessTransport): CommerceClient;
export {};

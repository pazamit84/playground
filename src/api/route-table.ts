import * as createPlatform from './contracts/create-platform.ts';
import * as createPlatformFeeRule from './contracts/create-platform-fee-rule.ts';
import * as createVendorFeeRule from './contracts/create-vendor-fee-rule.ts';
import * as getFeeReport from './contracts/get-fee-report.ts';
import * as getPlatformBalances from './contracts/get-platform-balances.ts';
import * as getVendorBalances from './contracts/get-vendor-balances.ts';
import * as getVendorFeeRule from './contracts/get-vendor-fee-rule.ts';
import * as listFailedEvents from './contracts/list-failed-events.ts';
import * as listFeeRules from './contracts/list-fee-rules.ts';
import * as listNegativeBalances from './contracts/list-negative-balances.ts';
import * as listVendorBalances from './contracts/list-vendor-balances.ts';
import * as listVendorTransactions from './contracts/list-vendor-transactions.ts';
import * as reprocessFailedEvents from './contracts/reprocess-failed-events.ts';
import { handler as createPlatformHandler } from './routes/create-platform.ts';
import { handler as createPlatformFeeRuleHandler } from './routes/create-platform-fee-rule.ts';
import { handler as createVendorFeeRuleHandler } from './routes/create-vendor-fee-rule.ts';
import { handler as getFeeReportHandler } from './routes/get-fee-report.ts';
import { handler as getPlatformBalancesHandler } from './routes/get-platform-balances.ts';
import { handler as getVendorBalancesHandler } from './routes/get-vendor-balances.ts';
import { handler as getVendorFeeRuleHandler } from './routes/get-vendor-fee-rule.ts';
import { handler as listFailedEventsHandler } from './routes/list-failed-events.ts';
import { handler as listFeeRulesHandler } from './routes/list-fee-rules.ts';
import { handler as listNegativeBalancesHandler } from './routes/list-negative-balances.ts';
import { handler as listVendorBalancesHandler } from './routes/list-vendor-balances.ts';
import { handler as listVendorTransactionsHandler } from './routes/list-vendor-transactions.ts';
import { handler as reprocessFailedEventsHandler } from './routes/reprocess-failed-events.ts';
import { defineRoute, type RouteDefinition } from './types.ts';

const ANY_ROLE = ['vendor_admin', 'platform_admin', 'operator'] as const;
const PLATFORM_ROLES = ['platform_admin', 'operator'] as const;
const OPERATOR_ONLY = ['operator'] as const;

/**
 * Every API route. The order is part of the contract: the generated OpenAPI document and the
 * cross-tenant test suite follow it.
 */
export const routeTable: readonly RouteDefinition[] = [
  defineRoute({
    id: 'get-vendor-balances',
    method: 'GET',
    url: '/v1/platforms/{platformId}/vendors/{vendorId}/balances',
    summary: "Get a vendor's current balance in every currency",
    roles: ANY_ROLE,
    tenant: 'platform_vendor',
    schema: getVendorBalances.schema,
    handler: getVendorBalancesHandler,
  }),
  defineRoute({
    id: 'list-vendor-transactions',
    method: 'GET',
    url: '/v1/platforms/{platformId}/vendors/{vendorId}/transactions',
    summary: "List a vendor's ledger transactions, newest first",
    roles: ANY_ROLE,
    tenant: 'platform_vendor',
    schema: listVendorTransactions.schema,
    handler: listVendorTransactionsHandler,
  }),
  defineRoute({
    id: 'list-vendor-balances',
    method: 'GET',
    url: '/v1/platforms/{platformId}/vendor-balances',
    summary: "List a platform's vendor balances",
    roles: PLATFORM_ROLES,
    tenant: 'platform',
    schema: listVendorBalances.schema,
    handler: listVendorBalancesHandler,
  }),
  defineRoute({
    id: 'get-platform-balances',
    method: 'GET',
    url: '/v1/platforms/{platformId}/balances',
    summary: "Get a platform's fee balance in every currency",
    roles: PLATFORM_ROLES,
    tenant: 'platform',
    schema: getPlatformBalances.schema,
    handler: getPlatformBalancesHandler,
  }),
  defineRoute({
    id: 'get-fee-report',
    method: 'GET',
    url: '/v1/platforms/{platformId}/fees',
    summary: 'Report the fees a platform earned between two days, per vendor',
    roles: PLATFORM_ROLES,
    tenant: 'platform',
    schema: getFeeReport.schema,
    handler: getFeeReportHandler,
  }),
  defineRoute({
    id: 'create-platform-fee-rule',
    method: 'POST',
    url: '/v1/platforms/{platformId}/fee-rules',
    summary: "Schedule a new version of the platform's default fee rule",
    roles: PLATFORM_ROLES,
    tenant: 'platform',
    schema: createPlatformFeeRule.schema,
    handler: createPlatformFeeRuleHandler,
  }),
  defineRoute({
    id: 'create-vendor-fee-rule',
    method: 'POST',
    url: '/v1/platforms/{platformId}/vendors/{vendorId}/fee-rules',
    summary: "Schedule a vendor's fee override, or its return to the platform default",
    roles: PLATFORM_ROLES,
    tenant: 'platform_vendor',
    schema: createVendorFeeRule.schema,
    handler: createVendorFeeRuleHandler,
  }),
  defineRoute({
    id: 'list-fee-rules',
    method: 'GET',
    url: '/v1/platforms/{platformId}/fee-rules',
    summary: "List a platform's fee rule history",
    roles: PLATFORM_ROLES,
    tenant: 'platform',
    schema: listFeeRules.schema,
    handler: listFeeRulesHandler,
  }),
  defineRoute({
    id: 'get-vendor-fee-rule',
    method: 'GET',
    url: '/v1/platforms/{platformId}/vendors/{vendorId}/fee-rule',
    summary: 'Explain which fee rule applies to a vendor now, and what is scheduled next',
    roles: ANY_ROLE,
    tenant: 'platform_vendor',
    schema: getVendorFeeRule.schema,
    handler: getVendorFeeRuleHandler,
  }),
  defineRoute({
    id: 'create-platform',
    method: 'POST',
    url: '/v1/platforms',
    summary: 'Register a platform',
    roles: OPERATOR_ONLY,
    tenant: 'none',
    schema: createPlatform.schema,
    handler: createPlatformHandler,
  }),
  defineRoute({
    id: 'list-failed-events',
    method: 'GET',
    url: '/v1/ops/failed-events',
    summary: 'List failed, pending or resolved events',
    roles: OPERATOR_ONLY,
    tenant: 'none',
    schema: listFailedEvents.schema,
    handler: listFailedEventsHandler,
  }),
  defineRoute({
    id: 'reprocess-failed-events',
    method: 'POST',
    url: '/v1/ops/failed-events/reprocess',
    summary: 'Retry failed or pending events',
    roles: OPERATOR_ONLY,
    tenant: 'none',
    schema: reprocessFailedEvents.schema,
    handler: reprocessFailedEventsHandler,
  }),
  defineRoute({
    id: 'list-negative-balances',
    method: 'GET',
    url: '/v1/ops/negative-balances',
    summary: 'List vendor balances below zero, longest negative first',
    roles: OPERATOR_ONLY,
    tenant: 'none',
    schema: listNegativeBalances.schema,
    handler: listNegativeBalancesHandler,
  }),
];

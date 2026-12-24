// Where a signed-in user belongs. Both apps share one sign-in page and use this to decide where to send people,
// so the rule lives on the server and the apps never disagree.
//
//  - agent:     the branch app (create transfers, receive cash, pay out).
//  - dashboard: the management web app (reports, configuration, users, audit).

export type Workspace = 'agent' | 'dashboard';

/** Permissions that only make sense at a branch counter. */
const AGENT_PERMISSIONS = ['transactions.create', 'transactions.collect', 'transactions.payout', 'payouts.incoming', 'cash.manage'];
/** Permissions that each unlock at least one dashboard page. */
const DASHBOARD_PERMISSIONS = ['reports.read', 'transactions.read', 'config.read', 'users.read', 'audit.read'];
/** Counter work: a user who does this daily should land in the agent app. */
const COUNTER_PERMISSIONS = ['transactions.create', 'transactions.collect', 'transactions.payout'];
/** Seeing more than the transaction list: these users manage rather than serve customers. */
const MANAGEMENT_PERMISSIONS = ['reports.read', 'config.read', 'users.read', 'audit.read'];

export function workspacesFor(a: { permissions: Set<string>; globalScope: boolean }): { workspaces: Workspace[]; home: Workspace } {
  const has = (list: string[]) => list.some((p) => a.permissions.has(p));
  const workspaces: Workspace[] = [];
  if (has(AGENT_PERMISSIONS)) workspaces.push('agent');
  if (has(MANAGEMENT_PERMISSIONS) || (has(DASHBOARD_PERMISSIONS) && !has(AGENT_PERMISSIONS))) workspaces.push('dashboard');
  // Counter staff tied to branches start in the agent app; everyone else (administrators with global scope,
  // branch managers, auditors) starts in the dashboard.
  const home: Workspace = has(COUNTER_PERMISSIONS) && !a.globalScope
    ? 'agent'
    : workspaces.includes('dashboard') ? 'dashboard' : 'agent';
  return { workspaces: workspaces.length ? workspaces : [home], home };
}

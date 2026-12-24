// Permission and role catalogue. Roles and their grants are data in the database; this file only seeds them.
// Ordinary business rules are NOT encoded here (see spec §4 and §6).

export const PERMISSIONS: Record<string, string> = {
  'branches.all': 'See and act on every branch (global scope)',
  'branches.read': 'View branch details',
  'branches.manage': 'Create, edit and deactivate branches',
  'users.read': 'View users and employees',
  'users.manage': 'Create users, assign roles and branches, reset accounts',
  'customers.create': 'Register customers',
  'customers.read': 'View customers',
  'transactions.create': 'Create transfers',
  'transactions.read': 'View transactions in scope',
  'transactions.collect': 'Record physical cash received (funds a transfer)',
  'transactions.payout': 'Verify payout codes and record cash paid',
  'payouts.incoming': 'View incoming transfers for the assigned branch',
  'cash.manage': 'Manage own cash session',
  'cash.monitor': 'Monitor branch cash positions',
  'reports.read': 'Access reports',
  'audit.read': 'Access audit logs',
  'config.read': 'View system configuration',
  'config.manage': 'Change system configuration (requires reason and is audited)',
  'sessions.revoke': 'Revoke user sessions',
};

export const ROLES: Record<string, { name: string; description: string; permissions: string[] }> = {
  ADMINISTRATOR: {
    name: 'Administrator',
    description: 'Global system access',
    permissions: Object.keys(PERMISSIONS),
  },
  BRANCH_MANAGER: {
    name: 'Branch Manager',
    description: 'Oversees assigned branch',
    permissions: [
      'branches.read', 'users.read', 'transactions.read', 'payouts.incoming',
      'cash.monitor', 'reports.read', 'customers.read', 'sessions.revoke',
    ],
  },
  CASHIER: {
    name: 'Cashier / Transaction Agent',
    description: 'Registers customers, creates transfers, receives cash',
    permissions: ['customers.create', 'customers.read', 'transactions.create', 'transactions.read', 'transactions.collect', 'cash.manage'],
  },
  PAYOUT_OFFICER: {
    name: 'Payout Officer',
    description: 'Pays out incoming transfers',
    permissions: ['payouts.incoming', 'transactions.read', 'transactions.payout', 'customers.read', 'cash.manage'],
  },
};

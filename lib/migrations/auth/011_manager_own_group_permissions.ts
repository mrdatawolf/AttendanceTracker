import { Migration, tableExists } from '../index';

const MANAGER_ROLE_ID = 2;

/**
 * Managers always have full CRUD on the group they belong to. Backfill that
 * for existing active managers: create the user_group_permissions row if
 * missing, or upgrade it to full CRUD if it was partial. Going forward this
 * is kept in place by ensureManagerGroupPermissions() in lib/queries-auth.ts.
 */
export const migration: Migration = {
  name: '011_manager_own_group_permissions',
  description: 'Grant every active Manager full CRUD on their own group',

  async up(db) {
    if (!(await tableExists(db, 'user_group_permissions'))) {
      console.log('     Table user_group_permissions missing, skipping');
      return;
    }

    const result = await db.execute({
      sql: `INSERT INTO user_group_permissions
              (user_id, group_id, can_create, can_read, can_update, can_delete, updated_at)
            SELECT id, group_id, 1, 1, 1, 1, CURRENT_TIMESTAMP
            FROM users
            WHERE role_id = ? AND is_active = 1 AND group_id IS NOT NULL
            ON CONFLICT(user_id, group_id) DO UPDATE SET
              can_create = 1, can_read = 1, can_update = 1, can_delete = 1,
              updated_at = CURRENT_TIMESTAMP
            WHERE can_create != 1 OR can_read != 1 OR can_update != 1 OR can_delete != 1`,
      args: [MANAGER_ROLE_ID],
    });
    console.log(`     Granted/upgraded own-group CRUD for ${result.rowsAffected} manager permission row(s)`);
  },

  async down() {
    console.log('     No-op: permissions granted to managers are left in place');
  },
};

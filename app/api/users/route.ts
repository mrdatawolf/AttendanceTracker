import { NextRequest, NextResponse } from 'next/server';
import {
  getAllUsers,
  getUserById,
  createUser,
  canUserManageUsers,
  type User
} from '@/lib/queries-auth';
import { getAuthUser, hashPassword, getClientIP, getUserAgent } from '@/lib/middleware/auth';
import { logAudit, ensureManagerGroupPermissions } from '@/lib/queries-auth';

function isMasterUser(authUser: Awaited<ReturnType<typeof getAuthUser>>): boolean {
  return authUser?.group?.is_master === 1;
}

async function canManageUserAccounts(authUser: Awaited<ReturnType<typeof getAuthUser>>): Promise<boolean> {
  if (!authUser) return false;
  return isMasterUser(authUser) || authUser.role?.can_manage_users === 1 || await canUserManageUsers(authUser.id);
}

export async function GET(request: NextRequest) {
  try {
    // Check authentication
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const hasFullUserAccess = authUser.group?.is_master === 1 || authUser.group?.can_view_all === 1;
    const isManagerRole = authUser.role_id === 2;

    // Users with the Administrator/manage-users role can open and use the Users tab
    // even when their group is not the master group.
    if (!await canManageUserAccounts(authUser) && !isManagerRole) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have permission to view users' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('id');

    // Employee picker for the admin "Linked Employee" field: every employee,
    // with the user each one is already linked to (if any).
    if (searchParams.get('employeeOptions') === '1') {
      if (!await canManageUserAccounts(authUser)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      const { db: attendanceDb } = await import('@/lib/db-sqlite');
      const empResult = await attendanceDb.execute(
        'SELECT id, first_name, last_name, employee_number, group_id, is_active FROM employees ORDER BY last_name, first_name'
      );
      const linkedUsers = (await getAllUsers()).filter(u => u.employee_id);
      const linkedBy = new Map(linkedUsers.map(u => [Number(u.employee_id), { id: u.id, username: u.username }]));
      return NextResponse.json(
        (empResult.rows as any[]).map(e => ({
          id: Number(e.id),
          first_name: e.first_name,
          last_name: e.last_name,
          employee_number: e.employee_number ?? undefined,
          group_id: e.group_id != null ? Number(e.group_id) : null,
          is_active: Number(e.is_active),
          linked_user: linkedBy.get(Number(e.id)) ?? null,
        }))
      );
    }

    if (userId) {
      const user = await getUserById(parseInt(userId));
      if (user) {
        // Managers can only see users in their group
        if (!hasFullUserAccess && isManagerRole && user.group_id !== authUser.group_id) {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        const { password_hash, ...userWithoutPassword } = user;
        return NextResponse.json({ ...userWithoutPassword, has_password: !!password_hash });
      } else {
        return NextResponse.json({ error: 'User not found' }, { status: 404 });
      }
    } else {
      const users = await getAllUsers();
      const usersWithoutPasswords = users.map(({ password_hash, ...user }) => ({ ...user, has_password: !!password_hash }));
      // Managers only see users in their own group
      if (!hasFullUserAccess && isManagerRole) {
        return NextResponse.json(usersWithoutPasswords.filter(u => u.group_id === authUser.group_id));
      }
      return NextResponse.json(usersWithoutPasswords);
    }
  } catch (error) {
    console.error('Error fetching users:', error);
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    // Check authentication
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Users with the Administrator/manage-users role can create accounts
    // even when their group is not the master group.
    if (!await canManageUserAccounts(authUser)) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have permission to create users' },
        { status: 403 }
      );
    }

    const body = await request.json();

    // Validate required fields
    if (!body.username || !body.password || !body.full_name || !body.group_id) {
      return NextResponse.json(
        { error: 'Missing required fields: username, password, full_name, group_id' },
        { status: 400 }
      );
    }

    // Hash the password
    const password_hash = await hashPassword(body.password);

    const newUser = await createUser({
      username: body.username,
      password_hash,
      full_name: body.full_name,
      email: body.email,
      group_id: body.group_id,
      role_id: body.role_id,
      is_active: body.is_active !== undefined ? body.is_active : 1,
      is_superuser: body.is_superuser !== undefined ? body.is_superuser : 0, // Deprecated but keep for compatibility
      color_mode: 'system',
      must_change_password: 1,
    });

    // Managers always get full CRUD on the group they belong to
    await ensureManagerGroupPermissions(newUser.id);

    // Log audit entry
    await logAudit({
      user_id: authUser.id,
      action: 'CREATE',
      table_name: 'users',
      record_id: newUser.id,
      new_values: JSON.stringify({
        username: newUser.username,
        full_name: newUser.full_name,
        email: newUser.email,
        group_id: newUser.group_id,
      }),
      ip_address: getClientIP(request),
      user_agent: getUserAgent(request),
    });

    // Don't send password hash
    const { password_hash: _, ...userWithoutPassword } = newUser;
    return NextResponse.json(userWithoutPassword);
  } catch (error) {
    console.error('Error creating user:', error);
    return NextResponse.json({ error: 'Failed to create user' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    // Check authentication
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Users with the Administrator/manage-users role can edit accounts
    // even when their group is not the master group.
    if (!await canManageUserAccounts(authUser)) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have permission to edit users' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const userId = body.id;

    if (!userId) {
      return NextResponse.json(
        { error: 'User ID is required' },
        { status: 400 }
      );
    }

    // Get old values for audit log
    const oldUser = await getUserById(userId);
    if (!oldUser) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Build update query
    const updates: string[] = [];
    const args: any[] = [];

    if (body.full_name !== undefined) {
      updates.push('full_name = ?');
      args.push(body.full_name);
    }

    if (body.email !== undefined) {
      updates.push('email = ?');
      args.push(body.email);
    }

    if (body.group_id !== undefined) {
      updates.push('group_id = ?');
      args.push(body.group_id);
    }

    if (body.role_id !== undefined) {
      updates.push('role_id = ?');
      args.push(body.role_id);
    }

    if (body.is_active !== undefined) {
      updates.push('is_active = ?');
      args.push(body.is_active);
    }

    if (body.is_superuser !== undefined) {
      updates.push('is_superuser = ?');
      args.push(body.is_superuser);
    }

    // Admin link/unlink of the user's employee profile (null clears it)
    if (body.employee_id !== undefined) {
      const newEmployeeId = body.employee_id === null ? null : Number(body.employee_id);
      if (newEmployeeId !== null) {
        if (!Number.isInteger(newEmployeeId) || newEmployeeId <= 0) {
          return NextResponse.json({ error: 'Invalid employee_id' }, { status: 400 });
        }
        const { db: attendanceDb } = await import('@/lib/db-sqlite');
        const emp = await attendanceDb.execute({
          sql: 'SELECT id FROM employees WHERE id = ?',
          args: [newEmployeeId],
        });
        if (emp.rows.length === 0) {
          return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
        }
        const { authDb } = await import('@/lib/db-auth');
        const taken = await authDb.execute({
          sql: 'SELECT username FROM users WHERE employee_id = ? AND id != ?',
          args: [newEmployeeId, userId],
        });
        if (taken.rows.length > 0) {
          const other = (taken.rows[0] as any).username;
          return NextResponse.json(
            { error: `That employee is already linked to user "${other}"` },
            { status: 409 }
          );
        }
      }
      updates.push('employee_id = ?');
      args.push(newEmployeeId);
    }

    if (body.password) {
      updates.push('password_hash = ?');
      args.push(await hashPassword(body.password));
    }

    if (updates.length === 0) {
      return NextResponse.json(
        { error: 'No fields to update' },
        { status: 400 }
      );
    }

    updates.push('updated_at = CURRENT_TIMESTAMP');
    args.push(userId);

    const { authDb } = await import('@/lib/db-auth');
    await authDb.execute({
      sql: `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
      args,
    });

    // Admin just linked an employee: make sure it has an abbreviation (auto-generate brands)
    if (body.employee_id !== undefined && body.employee_id !== null) {
      const { ensureEmployeeAbbreviation } = await import('@/lib/abbreviation-server');
      await ensureEmployeeAbbreviation(Number(body.employee_id));
    }

    // Became a manager, joined a group, or was reactivated: grant full CRUD on own group
    await ensureManagerGroupPermissions(Number(userId));

    // Get updated user
    const updatedUser = await getUserById(userId);

    // Log audit entry
    await logAudit({
      user_id: authUser.id,
      action: 'UPDATE',
      table_name: 'users',
      record_id: userId,
      old_values: JSON.stringify({
        full_name: oldUser.full_name,
        email: oldUser.email,
        group_id: oldUser.group_id,
        is_active: oldUser.is_active,
        employee_id: oldUser.employee_id ?? null,
      }),
      new_values: JSON.stringify({
        full_name: updatedUser?.full_name,
        email: updatedUser?.email,
        group_id: updatedUser?.group_id,
        is_active: updatedUser?.is_active,
        employee_id: updatedUser?.employee_id ?? null,
      }),
      ip_address: getClientIP(request),
      user_agent: getUserAgent(request),
    });

    if (updatedUser) {
      const { password_hash, ...userWithoutPassword } = updatedUser;
      return NextResponse.json({ ...userWithoutPassword, has_password: !!password_hash });
    }

    return NextResponse.json({ error: 'Failed to fetch updated user' }, { status: 500 });
  } catch (error) {
    console.error('Error updating user:', error);
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    // Check authentication
    const authUser = await getAuthUser(request);
    if (!authUser) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // Keep deactivation aligned with the Users tab: Administrator/manage-users
    // can deactivate users without also needing master-group membership.
    if (!await canManageUserAccounts(authUser)) {
      return NextResponse.json(
        { error: 'Forbidden: You do not have permission to delete users' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('id');

    if (!userId) {
      return NextResponse.json(
        { error: 'User ID is required' },
        { status: 400 }
      );
    }

    // Get user for audit log
    const user = await getUserById(parseInt(userId));
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Don't actually delete, just deactivate
    const { authDb } = await import('@/lib/db-auth');
    await authDb.execute({
      sql: 'UPDATE users SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      args: [userId],
    });

    // Log audit entry
    await logAudit({
      user_id: authUser.id,
      action: 'DELETE',
      table_name: 'users',
      record_id: parseInt(userId),
      old_values: JSON.stringify({
        username: user.username,
        full_name: user.full_name,
        is_active: user.is_active,
      }),
      new_values: JSON.stringify({
        is_active: 0,
      }),
      ip_address: getClientIP(request),
      user_agent: getUserAgent(request),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting user:', error);
    return NextResponse.json({ error: 'Failed to delete user' }, { status: 500 });
  }
}

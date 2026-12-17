import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import {
  employeeInputSchema,
  employeeRequestSchema,
  employeeSignInLinkSchema,
  importSchema,
  listQueryParts,
  passwordChangeSchema,
  passwordSchema,
  signInSchema,
  tokenSchema,
} from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { parse } from '../../platform/validate';
import { conflict, notFound } from '../../platform/errors';
import { routeLimit } from '../../platform/rate-limit';
import * as assets from '../assets';
import { actorOf, staffRolesByEmail, visibleStaffLogin, type Guards } from '../identity';
import * as requests from '../requests';
import * as directory from './directory';
import { clearEmployeeCookie } from './guard';
import { deleteEmployeeSession, employeeCookieName, EMPLOYEE_SESSION_HOURS, findEmployeeSession, type EmployeeSession } from './sessions';
import { changeAccess, deleteEmployee, firstPasswordHash } from './access';
import { changeEmployeePassword, setEmployeePassword, signInEmployee, withAccess } from './password';
import { requestSignInLink, useSignInLink } from './sign-in';

const idParams = z.object({ id: z.string().uuid() });
const requestParams = z.object({ id: z.string().min(1).max(40) });

function employeeOf(request: FastifyRequest): EmployeeSession {
  if (!request.employee) throw new Error('Route is missing the employee guard');
  return request.employee;
}

export function registerEmployeeRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards, requireEmployee: preHandlerAsyncHookHandler) {
  const limit = (max: number, minutes: number) => routeLimit(config, max, minutes);

  // ---- Public: ask for a sign-in link, and use it.
  app.post('/api/public/employee/sign-in-link', { config: limit(10, 15) }, async (request, reply) => {
    const { email } = parse(employeeSignInLinkSchema, request.body);
    await requestSignInLink(db, config, email, request.ip);
    return reply.status(202).send({ message: 'If that email is in the employee directory, a sign-in link is on its way. It works for 15 minutes.' });
  });

  const startSession = (reply: import('fastify').FastifyReply, sessionToken: string) =>
    reply.setCookie(employeeCookieName(config), sessionToken, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.COOKIE_SECURE,
      maxAge: EMPLOYEE_SESSION_HOURS * 3600,
    });

  app.post('/api/public/employee/session', { config: limit(20, 15) }, async (request, reply) => {
    const { token } = parse(tokenSchema, request.body);
    const sessionToken = await useSignInLink(db, token, { ip: request.ip, userAgent: request.headers['user-agent'] });
    request.log.info({ event: 'employee.signed_in', ip: request.ip }, 'employee signed in with a link');
    startSession(reply, sessionToken);
    return reply.status(204).send();
  });

  // Password sign-in for everyone in the directory (Admins and Roots use their staff password).
  app.post('/api/public/employee/sign-in', { config: limit(20, 15) }, async (request, reply) => {
    const { email, password } = parse(signInSchema, request.body);
    const sessionToken = await signInEmployee(db, config, email, password, { ip: request.ip, userAgent: request.headers['user-agent'] });
    request.log.info({ event: 'employee.signed_in', ip: request.ip }, 'employee signed in with a password');
    startSession(reply, sessionToken);
    return reply.status(204).send();
  });

  app.post('/api/employee/password', { preHandler: requireEmployee, config: limit(10, 15) }, async (request, reply) => {
    const input = parse(passwordChangeSchema, request.body);
    await changeEmployeePassword(db, employeeOf(request), input.currentPassword, input.newPassword);
    return reply.status(204).send();
  });

  app.post('/api/employee/sign-out', async (request, reply) => {
    const token = request.cookies[employeeCookieName(config)];
    if (token) {
      const session = await findEmployeeSession(db, token);
      if (session) await deleteEmployeeSession(db, session.sessionId);
    }
    clearEmployeeCookie(reply, config);
    return reply.status(204).send();
  });

  // ---- Signed-in employee: their own requests only.
  app.get('/api/employee/me', { preHandler: requireEmployee }, async (request) => {
    const me = employeeOf(request);
    const list = await requests.listRequestsForEmployee(db, me.employeeId);
    const unitIds = [...new Set(list.map((r) => r.assigned_asset_id).filter((x): x is string => !!x))];
    const units = await Promise.all(unitIds.map((id) => assets.getAsset(db, id)));
    const unitById = new Map(units.filter((u) => !!u).map((u) => [u!.id, { brand: u!.brand, model: u!.model, service_id: u!.service_id, category: u!.category }]));
    return {
      employee: { name: me.name, employeeId: me.employeeId, email: me.email },
      requests: list.map((r) => ({
        id: r.id,
        type: r.type,
        category: r.category,
        reason: r.reason,
        status: r.status,
        requested_at: r.requested_at,
        return_date: r.return_date,
        replacement_service_id: r.replacement_service_id,
        rejection_reason: r.rejection_reason,
        assigned_at: r.assigned_at,
        actual_return_date: r.actual_return_date,
        unit: r.assigned_asset_id ? (unitById.get(r.assigned_asset_id) ?? null) : null,
      })),
      limits: { maxOpen: config.PUBLIC_MAX_OPEN_PER_EMPLOYEE },
    };
  });

  app.post('/api/employee/requests', { preHandler: requireEmployee, config: limit(20, 60) }, async (request, reply) => {
    const me = employeeOf(request);
    const input = parse(employeeRequestSchema, request.body);
    const created = await requests.submitAsEmployee(db, config, { employee_id: me.employeeId, name: me.name, email: me.email }, input, request.ip);
    return reply.status(201).send({ id: created.id, status: created.status });
  });

  app.patch('/api/employee/requests/:id', { preHandler: requireEmployee }, async (request) => {
    const { id } = parse(requestParams, request.params);
    const input = parse(employeeRequestSchema, request.body);
    const r = await requests.editOwnRequest(db, employeeOf(request).employeeId, id, input);
    return { request: { id: r.id, status: r.status } };
  });

  app.post('/api/employee/requests/:id/cancel', { preHandler: requireEmployee }, async (request) => {
    const { id } = parse(requestParams, request.params);
    const r = await requests.cancelOwnRequest(db, employeeOf(request).employeeId, id);
    return { request: { id: r.id, status: r.status } };
  });

  // ---- The directory: any admin can look people up; only Root changes it.
  const listQuery = z.object({
    page: listQueryParts.paging.page,
    pageSize: listQueryParts.paging.pageSize,
    q: z.string().trim().max(120).optional(),
    status: z.enum(['ACTIVE', 'LEFT']).optional(),
  });

  app.get('/api/employees', { preHandler: guards.requireUser }, async (request) => {
    const page = await directory.listEmployees(db, parse(listQuery, request.query));
    const roles = await staffRolesByEmail(db, page.items.map((e) => e.email));
    return { ...page, items: await withAccess(db, page.items, roles) };
  });

  app.post('/api/employees/:id/password', { preHandler: guards.requireUser }, async (request, reply) => {
    const { id } = parse(idParams, request.params);
    const { password } = parse(z.object({ password: passwordSchema }), request.body);
    await setEmployeePassword(db, id, password);
    return reply.status(204).send();
  });

  // Admins and Roots add people, optionally with a first password so they can sign in at once.
  app.post('/api/employees', { preHandler: guards.requireUser }, async (request, reply) => {
    const input = parse(employeeInputSchema, request.body);
    const { password } = parse(z.object({ password: passwordSchema.optional().or(z.literal('').transform(() => undefined)) }), request.body);
    const passwordHash = await firstPasswordHash(db, input.email, password);
    const employee = await directory.createEmployee(db, input, passwordHash);
    return reply.status(201).send({ employee });
  });

  // Employee, Admin or Root. The identity module decides who may grant what.
  app.post('/api/employees/:id/access', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { access } = parse(z.object({ access: z.enum(['EMPLOYEE', 'ADMIN', 'ROOT']) }), request.body);
    await changeAccess(db, actorOf(request), id, access);
    request.log.info({ event: 'employee.access_changed', by: actorOf(request).id, employee: id, access }, 'access changed');
    return { ok: true };
  });

  app.delete('/api/employees/:id', { preHandler: guards.requireUser }, async (request, reply) => {
    const { id } = parse(idParams, request.params);
    await deleteEmployee(db, id);
    request.log.info({ event: 'employee.deleted', by: actorOf(request).id, employee: id }, 'employee deleted');
    return reply.status(204).send();
  });

  // Staff sign in with the email on their staff account, so their directory email can't move
  // away from it, and someone with staff access can't be marked as left while keeping the console.
  const staffGuard = async (id: string, message: string) => {
    const person = await directory.getEmployee(db, id);
    if (!person) throw notFound('That person is no longer in the directory.');
    if (await visibleStaffLogin(db, person.email)) throw conflict(message);
    return person;
  };

  app.patch('/api/employees/:id', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    const input = parse(employeeInputSchema, request.body);
    const person = await directory.getEmployee(db, id);
    if (person && person.email !== input.email.trim().toLowerCase()) {
      await staffGuard(id, 'This person has staff access, and their email is how they sign in. Make them an Employee first, then change it.');
    }
    return { employee: await directory.updateEmployee(db, id, input) };
  });

  app.post('/api/employees/:id/status', { preHandler: guards.requireRoot }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { status } = parse(z.object({ status: z.enum(['ACTIVE', 'LEFT']) }), request.body);
    if (status === 'LEFT') await staffGuard(id, 'This person has staff access. Make them an Employee first, then mark them as left.');
    return { employee: await directory.setEmployeeStatus(db, id, status) };
  });

  app.post('/api/employees/import', { preHandler: guards.requireRoot, bodyLimit: 12 * 1024 * 1024 }, async (request) => {
    const { csv } = parse(importSchema, request.body, { allowNul: true });
    return { report: await directory.importEmployees(db, csv) };
  });

}

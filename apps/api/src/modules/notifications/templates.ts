import type { Config } from '../../config';

/** What an email about a request needs to know. Passed in by the module that changed it. */
export interface RequestFacts {
  id: string;
  employee_name: string;
  employee_email: string | null;
  category: string | null;
  return_date: string | null;
  rejection_reason?: string | null;
  return_note?: string | null;
}

export interface UnitFacts {
  brand: string;
  model: string;
  service_id: string;
  category: string;
}

export type RequestEvent = 'approved' | 'rejected' | 'assigned' | 'returned' | 'due_soon' | 'overdue';

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
const what = (r: RequestFacts) => (r.category ? `${r.category.toLowerCase() === 'mobiles' ? 'mobile phone' : r.category}` : 'device');
const unitLine = (u: UnitFacts) => `${u.brand} ${u.model}`.trim() + ` (asset tag ${u.service_id})`;
const footer = (config: Config, r: RequestFacts) =>
  `\n\nYou can check this request at any time at ${config.APP_BASE_URL} with request ID ${r.id}.\n\nThis is an automatic message from Nexus Inventory.`;

/** Plain-text emails to an employee about their request. Short, and no tracking or images. */
export function requestEmail(config: Config, event: RequestEvent, r: RequestFacts, unit?: UnitFacts): { subject: string; body: string } {
  const hi = `Hi ${firstName(r.employee_name)},\n\n`;
  switch (event) {
    case 'approved':
      return {
        subject: `Your ${what(r)} request ${r.id} is approved`,
        body: `${hi}Your request ${r.id} for a ${what(r)} is approved. The IT team will hand a device over to you soon.${footer(config, r)}`,
      };
    case 'rejected':
      return {
        subject: `Your ${what(r)} request ${r.id} was not approved`,
        body: `${hi}Your request ${r.id} for a ${what(r)} was not approved.${r.rejection_reason ? `\n\nReason given: ${r.rejection_reason}` : ''}\n\nIf you have questions, please contact the IT team.${footer(config, r)}`,
      };
    case 'assigned':
      return {
        subject: `A ${what(r)} has been handed over to you (${r.id})`,
        body: `${hi}${unit ? unitLine(unit) : `A ${what(r)}`} has been handed over to you for request ${r.id}.${r.return_date ? `\n\nPlease return it by ${r.return_date}.` : ''}${footer(config, r)}`,
      };
    case 'returned':
      return {
        subject: `Return received for request ${r.id}`,
        body: `${hi}The IT team has received ${unit ? unitLine(unit) : `the ${what(r)}`} back from you. Thank you.${footer(config, r)}`,
      };
    case 'due_soon':
      return {
        subject: `Reminder: please return your ${what(r)} by ${r.return_date}`,
        body: `${hi}This is a reminder that ${unit ? unitLine(unit) : `the ${what(r)}`} from request ${r.id} is due back by ${r.return_date}.${footer(config, r)}`,
      };
    case 'overdue':
      return {
        subject: `Your ${what(r)} was due back on ${r.return_date}`,
        body: `${hi}${unit ? unitLine(unit) : `The ${what(r)}`} from request ${r.id} was due back on ${r.return_date}. Please return it to the IT team, or ask them for more time.${footer(config, r)}`,
      };
  }
}

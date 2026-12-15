// Checks the audit log's hash chain and prints its latest link.
//   npm run audit-verify                      check the whole chain
//   npm run audit-verify -- <seq>:<hash>      also check a link saved earlier is unchanged
// Save the printed link somewhere the database's owners can't change (a
// ticket, an email to yourself); checking against it later catches a chain
// that was rebuilt after an edit.
import { chainHead, sealAuditEvents, verifyAuditChain } from '../modules/audit';
import { openDb } from './shared';

const { db } = openDb();
let code = 0;
try {
  const arg = process.argv[2];
  const saved = arg ? /^(\d+):([0-9a-f]{64})$/i.exec(arg.trim()) : null;
  if (arg && !saved) {
    console.error('The saved link should look like 12345:<64 hex characters>, as this command prints it.');
    code = 2;
  } else {
    await sealAuditEvents(db, 5000, 1000);
    const problems = await verifyAuditChain(db, saved ? { seq: saved[1]!, hash: saved[2]!.toLowerCase() } : undefined);
    const head = await chainHead(db);
    if (problems.length) {
      code = 1;
      console.error(`The audit log has ${problems.length} problem(s):`);
      for (const p of problems.slice(0, 50)) console.error(`  ${p.problem}${p.seq ? ` (link ${p.seq})` : ''}${p.event_id ? ` (event ${p.event_id})` : ''}`);
      if (problems.length > 50) console.error(`  ...and ${problems.length - 50} more`);
    } else {
      console.log('The audit log is intact.');
    }
    if (head) console.log(`Latest link: ${head.seq}:${head.hash}`);
  }
} finally {
  await db.destroy();
}
process.exit(code);

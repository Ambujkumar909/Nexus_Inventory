import { useCallback } from 'react';
import type { AssetDto, RequestRow } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { assets, requests } from '../api/endpoints';
import { useConfirm } from '../ui/Confirm';
import { useToast } from '../ui/Toast';

/** Run one server action and turn the answer into a toast. Returns true on success. */
export function useRunner() {
  const toast = useToast();
  return useCallback(
    async (work: () => Promise<unknown>, success: string, notes?: (r: unknown) => string[] | undefined): Promise<boolean> => {
      try {
        const r = await work();
        toast.success(success);
        for (const n of notes?.(r) ?? []) toast.info(n);
        return true;
      } catch (e) {
        toast.error(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
        return false;
      }
    },
    [toast],
  );
}

const notesOf = (r: unknown) => (r as { notes?: string[] } | undefined)?.notes;

/** Request actions shared by the dashboard, queue and loans pages. */
export function useRequestActions() {
  const confirm = useConfirm();
  const run = useRunner();

  const approve = useCallback(
    async (r: RequestRow) => {
      const ok = await confirm({ title: 'Approve request', message: `Approve ${r.id} for ${r.employee_name}?`, confirmLabel: 'Approve' });
      if (!ok) return false;
      return run(() => requests.approve(r.id), `Approved ${r.id}.`);
    },
    [confirm, run],
  );

  const reject = useCallback(
    async (r: RequestRow) => {
      const ok = await confirm({
        title: 'Reject request',
        message: `Reject ${r.id} for ${r.employee_name}?`,
        confirmLabel: 'Reject',
        danger: true,
        input: { label: 'Reason (optional)', placeholder: 'Shown in the audit record', multiline: true },
      });
      if (!ok) return false;
      return run(() => requests.reject(r.id, ok.text || undefined), `Rejected ${r.id}.`);
    },
    [confirm, run],
  );

  // Any admin can accept a return (issue M1, decision 2). Optional repair hand-off (issue M10).
  const acceptReturn = useCallback(
    async (r: RequestRow) => {
      const unit = r.asset ? `${r.asset.brand} ${r.asset.model} (${r.asset.service_id})` : 'the device';
      const ok = await confirm({
        title: 'Accept return',
        message: `Mark ${unit} as returned by ${r.employee_name}?`,
        confirmLabel: 'Accept return',
        input: { label: 'Condition note (optional)', placeholder: 'e.g. scratched lid, charger missing' },
        checkbox: { label: 'Send the device to repair instead of back to stock' },
      });
      if (!ok) return false;
      return run(() => requests.acceptReturn(r.id, { toRepair: ok.checked, note: ok.text || undefined }), `Return recorded for ${r.id}.`, notesOf);
    },
    [confirm, run],
  );

  return { approve, reject, acceptReturn };
}

/** Asset actions for the registry. */
export function useAssetActions() {
  const confirm = useConfirm();
  const run = useRunner();

  const sendToRepair = useCallback(
    async (a: AssetDto) => {
      const ok = await confirm({
        title: 'Send to repair',
        message: `Send ${a.brand} ${a.model} (${a.service_id}) to repair? It can't be assigned until the repair is finished.`,
        confirmLabel: 'Send to repair',
        input: { label: 'What is wrong', required: true, multiline: true },
      });
      if (!ok) return false;
      return run(() => assets.sendToRepair(a.id, ok.text), `${a.service_id} is in repair.`);
    },
    [confirm, run],
  );

  const finishRepair = useCallback(
    async (a: AssetDto) => {
      const ok = await confirm({ title: 'Finish repair', message: `Put ${a.service_id} back in stock as available?`, confirmLabel: 'Back to stock' });
      if (!ok) return false;
      return run(() => assets.finishRepair(a.id), `${a.service_id} is available again.`);
    },
    [confirm, run],
  );

  const scrap = useCallback(
    async (a: AssetDto) => {
      const assigned = a.status === 'ASSIGNED';
      const ok = await confirm({
        title: 'Scrap device',
        danger: true,
        confirmLabel: 'Scrap',
        message: assigned
          ? `${a.service_id} is assigned right now. Scrapping it also closes the open loan. This can't be undone.`
          : `Scrap ${a.brand} ${a.model} (${a.service_id})? This can't be undone.`,
        input: { label: 'Reason (optional)', multiline: true },
      });
      if (!ok) return false;
      return run(() => assets.scrap(a.id, ok.text || undefined), `${a.service_id} was scrapped.`, notesOf);
    },
    [confirm, run],
  );

  return { sendToRepair, finishRepair, scrap };
}

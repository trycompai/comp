import { app, BrowserWindow, dialog } from 'electron';
import { log } from './logger';
import { approveOrganization, getApprovedOrganizationIds } from './store';

interface ListedOrganization {
  organizationId: string;
  organizationName: string;
}

/**
 * Narrows the organizations the API lists for this user to the ones they let
 * this device report to.
 *
 * Being listed only means some organization holds a membership for the user's
 * address, and an organization can hold one the user never agreed to. So each
 * organization is asked about once, by name, before the laptop's identity and
 * check results are sent to it. An answer of Allow is remembered; a refusal is
 * asked again at the next sign-in.
 */
export function chooseOrganizationsToReport<T extends ListedOrganization>({
  userId,
  organizations,
}: {
  userId: string;
  organizations: T[];
}): T[] {
  const approved = new Set(getApprovedOrganizationIds(userId));
  const unasked = organizations.filter((org) => !approved.has(org.organizationId));
  if (unasked.length === 0) return organizations;

  // The question follows the browser tab that just finished sign-in, so it
  // opens behind it unless the agent (a tray-only app on macOS) comes forward.
  app.dock?.show();
  app.focus({ steal: true });

  const allowed = new Set(
    unasked.filter((org) => askToReport(org)).map((org) => org.organizationId),
  );

  if (!BrowserWindow.getAllWindows().some((window) => window.isVisible())) {
    app.dock?.hide();
  }

  for (const organizationId of allowed) {
    approveOrganization({ userId, organizationId });
  }

  return organizations.filter(
    (org) => approved.has(org.organizationId) || allowed.has(org.organizationId),
  );
}

function askToReport(org: ListedOrganization): boolean {
  const choice = dialog.showMessageBoxSync({
    type: 'question',
    title: 'Report This Device?',
    message: `Report this device's compliance to ${org.organizationName}?`,
    detail:
      "Comp AI will send this computer's name, serial number, model, operating system version and security check results to this organization every hour. Allow only organizations you work for.",
    buttons: ['Allow', "Don't Allow"],
    // Enter or Escape never shares anything: allowing takes a deliberate click.
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });

  if (choice !== 0) {
    log(`User declined reporting to ${org.organizationName} (${org.organizationId})`);
    return false;
  }
  return true;
}

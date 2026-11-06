// HOME (UX_SPEC 2.5): the rule the server picked is rendered, never computed (AC-HOME-01, AC-HOME-02, AC-HOME-03),
// and Guided draws no dashboard tile (AC-HOME-04). The scenarios come from the fake API, so the same specs will run
// against the real server once `GET /api/home` exists.
import { expect, test } from '@playwright/test';
import { main, open, signIn } from '../../helpers';

test.describe('HOME', () => {
  test('AC-HOME-01 with no engine installed Home shows rule 6 and no other primary card', async ({ page }) => {
    await signIn(page, '/', { state: 'fresh' });
    const card = main(page).locator('[data-primary-card]');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute('data-rule-id', '6');
    await expect(card.getByRole('heading', { name: 'Set up Ligandry' })).toBeVisible();
    await expect(card.getByText('Ligandry finds out what this computer can do and installs only what you choose.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Set up Ligandry' })).toBeEnabled();
  });

  test('rule 7 offers the Example screen when an engine is ready and there are no screens', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    const card = main(page).locator('[data-primary-card]');
    await expect(card).toHaveAttribute('data-rule-id', '7');
    await expect(card.getByRole('heading', { name: 'Run the Example screen' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Run the Example screen' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Start my own screen' })).toBeVisible();
    // The duration is printed only once it was measured on this computer (3.13): the fake API has no measurement.
    await expect(card).not.toContainText('About');
  });

  test('AC-HOME-02 an interrupted install shows rule 1 above all later rules', async ({ page }) => {
    await signIn(page, '/', { state: 'interrupted_install' });
    const card = main(page).locator('[data-primary-card]');
    await expect(card).toHaveAttribute('data-rule-id', '1');
    await expect(card.getByRole('heading', { name: 'Setup was interrupted' })).toBeVisible();
    await expect(card).toContainText('Nothing is half-installed.');
  });

  test('AC-HOME-04 Guided renders no dashboard tile and keeps the three lists', async ({ page }) => {
    await signIn(page, '/', { state: 'screens' });
    await expect(main(page).locator('[data-bridge]')).toHaveCount(0);
    for (const heading of ['Recent screens', 'Drafts', 'Engines']) {
      await expect(main(page).getByRole('heading', { name: heading })).toBeVisible();
    }
    await expect(main(page).getByText('This computer')).toBeVisible();
  });

  test('the attention strip lists the unresolved notices and a blocking one cannot be snoozed', async ({ page }) => {
    await signIn(page, '/', { state: 'attention' });
    const strip = main(page).locator('[data-attention]');
    await expect(strip).toHaveAttribute('data-attention', '2');
    const blocking = main(page).locator('[data-notice="S42"]');
    await expect(blocking).toContainText('AutoDock-GPU was built for an RTX 5070 but this computer now has an RTX 4060');
    await expect(blocking.getByRole('button', { name: 'Rebuild for this computer' })).toBeVisible();
    await expect(blocking.getByRole('button', { name: 'Snooze for 7 days' })).toHaveCount(0);
    await expect(main(page).locator('[data-notice="ENG-STALE"]').getByRole('button', { name: 'Snooze for 7 days' })).toBeVisible();
  });

  test('a failing /api/home shows the four-part panel and keeps the rail working', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    await open(page, '/', { state: 'ready', fault: 'home_down' });
    await expect(main(page).getByText('Ligandry could not work out what to do next.')).toBeVisible();
    await expect(main(page).getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Doctor' })).toBeVisible();
  });

  test('the session token is exchanged once and leaves no trace in the URL', async ({ page }) => {
    await signIn(page, '/', { state: 'ready' });
    expect(page.url()).not.toContain('#t=');
    await expect(main(page).locator('[data-primary-card]')).toBeVisible();
  });
});

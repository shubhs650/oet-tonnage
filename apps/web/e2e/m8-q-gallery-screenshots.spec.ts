// `pnpm screenshots` for M8 Q (ADR-0100): the M8 gallery. Every screen of the sample project (one equipment per type), the
// menus, every dialog and Home, in every style (four since ADR-0113), light and dark, at 1366×768 and 1920×1080. Writes to
// screenshots/m8/q/ (copy the folder to the project's shared screenshots folder). One test per style/theme/size so the
// set can be re-taken in parts: `pnpm screenshots -g "m8-q drafting"`.
import { expect, test, type Page } from '@playwright/test';
import { STYLES, expectStyle, withStyle } from './style-fixture';

const SIZES = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;

const VIEWS = [
  { name: 'drum-elements', tag: 'V-101', tab: 'Elements' },
  { name: 'drum-nozzles', tag: 'V-101', tab: 'Nozzles' },
  { name: 'column-elements', tag: 'C-101', tab: 'Elements' },
  { name: 'reactor-elements', tag: 'R-301', tab: 'Elements' },
  { name: 'exchanger', tag: 'E-201', tab: 'Exchanger' },
  { name: 'hairpin-piping', tag: 'E-401', tab: 'Piping/coils' },
  { name: 'tank', tag: 'T-301', tab: 'Tank' },
  { name: 'sphere-elements', tag: 'TK-501', tab: 'Elements' },
  { name: 'silo-elements', tag: 'S-401', tab: 'Elements' },
  { name: 'custom-lump', tag: 'AC-101', tab: 'Lump weights' },
] as const;

async function settle(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
}

for (const style of STYLES) {
  for (const size of SIZES) {
    for (const theme of ['light', 'dark'] as const) {
      test(`m8-q ${style} ${size.width}x${size.height} ${theme}`, async ({ page }) => {
        test.setTimeout(240_000);
        const tag = `${size.width}x${size.height}-${theme}`;
        const shot = async (name: string) => {
          await settle(page);
          await page.screenshot({ path: `screenshots/m8/q/${style}-${name}-${tag}.png` });
        };
        const drawer = size.width <= 1366;
        await page.setViewportSize(size);
        await withStyle(page, style, theme);
        await page.goto('/');
        await expectStyle(page, style);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await shot('home-first-run');

        // Tour card over the sample project.
        await page.getByRole('button', { name: 'Open sample project', exact: true }).click();
        await expect(page.getByTestId('tour-card')).toBeVisible();
        await expect(page.getByTestId('totals-strip').locator('dd[data-live="true"]')).toHaveCount(5);
        await shot('tour-card');
        await page.getByRole('button', { name: 'Skip tour' }).click();
        await page
          .getByRole('button', { name: 'Dismiss' })
          .click({ timeout: 2000 })
          .catch(() => undefined);

        // Every sample equipment, in the tab that shows it best.
        const tree = page.getByRole('navigation', { name: 'Project tree' });
        for (const view of VIEWS) {
          if (drawer) await page.locator('button[aria-controls="project-tree"]').click();
          await tree.getByRole('button', { name: new RegExp(`\\b${view.tag}\\b`) }).click();
          if (drawer) await page.keyboard.press('Escape');
          await page.getByRole('tab', { name: view.tab, exact: true }).click();
          await expect(page.getByTestId('totals-strip').locator('dd[data-live="true"]')).toHaveCount(5);
          await page.waitForTimeout(900); // the sketch draw-in (420 ms + stagger) must have finished
          await shot(view.name);
        }

        // The live panel on its own (a drawer below 1500 px).
        if (drawer) {
          await page.locator('button[aria-controls="project-tree"]').click();
          await tree.getByRole('button', { name: /\bV-101\b/ }).click();
          await page.keyboard.press('Escape');
          await page.getByRole('button', { name: 'Show live panel' }).click();
          await page.waitForTimeout(900);
          await shot('live-panel-drawer');
          await page.getByRole('button', { name: 'Hide live panel' }).click();
        } else {
          await page
            .locator('[data-ui="live-panel"]')
            .first()
            .screenshot({
              path: `screenshots/m8/q/${style}-live-panel-${tag}.png`,
            });
        }

        // Menus.
        await page.getByRole('button', { name: 'Package', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Export package…' }).hover();
        await shot('menu-package');
        await page.getByRole('menuitem', { name: 'Export package…' }).click();
        const exportDialog = page.getByRole('dialog', { name: 'Export package' });
        await exportDialog.getByRole('textbox', { name: 'Prepared by' }).fill('A. Estimator');
        await shot('dialog-export');
        await page.keyboard.press('Escape');
        await expect(exportDialog).toBeHidden();

        await page.getByRole('button', { name: 'Reports', exact: true }).click();
        await page.getByRole('menuitem').first().hover();
        await shot('menu-reports');
        await page.keyboard.press('Escape');

        // Compare.
        await page.getByRole('button', { name: 'Package', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Compare packages…' }).click();
        await expect(page.getByRole('dialog', { name: 'Compare packages' })).toBeVisible();
        await shot('dialog-compare');
        await page.keyboard.press('Escape');

        // Revisions.
        await page.getByRole('button', { name: /^Revisions/ }).click();
        const revisions = page.getByRole('dialog', { name: /^Revisions/ });
        await revisions.getByRole('textbox', { name: 'Prepared by' }).fill('A. Estimator');
        await revisions.getByRole('textbox', { name: 'Initials' }).fill('AE');
        await revisions.getByRole('textbox', { name: 'Reason' }).fill('For enquiry');
        await revisions.getByRole('button', { name: /^Issue rev/ }).click();
        await expect(revisions.getByRole('status').first()).toContainText('issued');
        await shot('dialog-revisions');
        await page.keyboard.press('Escape');

        // Settings (Appearance), Standard packs, Library, Help.
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        const settings = page.getByRole('dialog', { name: 'Settings' });
        await expect(settings).toBeVisible();
        await shot('dialog-settings');
        await settings.getByRole('button', { name: 'Manage packs…' }).click();
        await expect(page.getByRole('dialog', { name: 'Standard packs' })).toBeVisible();
        await shot('dialog-packs');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: /^Library:/ }).click();
        await expect(page.getByRole('dialog', { name: 'Library' })).toBeVisible();
        await shot('dialog-library');
        await page.keyboard.press('Escape');
        await page.getByTestId('help-open').click();
        await expect(page.getByRole('dialog', { name: 'Help' })).toBeVisible();
        await shot('dialog-help');
        await page.keyboard.press('Escape');

        // Quick start (new equipment).
        if (drawer) await page.getByRole('button', { name: 'Show project tree' }).click();
        await page
          .getByRole('button', { name: /^Add an equipment to/ })
          .first()
          .click();
        await expect(page.getByRole('dialog', { name: 'New equipment' })).toBeVisible();
        await shot('dialog-quick-start');
        await page.keyboard.press('Escape');

        // Home with the register of projects.
        await page.getByTestId('home-toggle').click();
        await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
        await shot('home-register');
      });
    }
  }
}

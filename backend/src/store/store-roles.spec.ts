import { coherentActions, STORE_ROLE_TEMPLATES } from './store-roles';
import { findViolations } from '../common/features/permission-dependencies';

describe('default store roles stay coherent (D-131)', () => {
  it('[BE-DEP-030] every template is coherent as written, and a plan without Sales or Manage promotions leaves out what needs them', () => {
    for (const template of STORE_ROLE_TEMPLATES) {
      expect(findViolations(template.actions)).toEqual([]);
      expect(coherentActions(template.actions)).toEqual([...template.actions]);
    }
    const handler = STORE_ROLE_TEMPLATES.find(
      (t) => t.name === 'Order Handler',
    )!;
    const withoutSales = coherentActions(
      handler.actions.filter((a) => a !== 'sales'),
    );
    expect(withoutSales).toEqual([
      'online_store.view',
      'online_store.payments.view',
    ]);
    const manager = STORE_ROLE_TEMPLATES.find(
      (t) => t.name === 'Store Manager',
    )!;
    const noPromotions = coherentActions(
      manager.actions.filter((a) => !a.startsWith('promotions.')),
    );
    expect(noPromotions).not.toContain('online_store.offers');
    expect(findViolations(noPromotions)).toEqual([]);
  });
});

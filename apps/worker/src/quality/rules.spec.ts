import { DQ, delayThresholds, THRESHOLDS } from './rules';

// ERD §2, Data quality: the seeded rules and their conditions.
describe('data-quality rule definitions', () => {
  it('uses the rule IDs the ERD seeds', () => {
    expect(Object.values(DQ)).toEqual(['DQ-001', 'DQ-002', 'DQ-003', 'DQ-004']);
  });

  it('thresholds match ERD §2', () => {
    expect(THRESHOLDS).toEqual({ delayAtLeastMinutes: 1440, delayBelowMinutes: -60, plannedWithinHours: 30 });
  });

  it('states the delay thresholds in the column unit, seconds being minutes times 60', () => {
    expect(delayThresholds('minutes')).toEqual({ atLeast: 1440, below: -60 });
    expect(delayThresholds('seconds')).toEqual({ atLeast: 86_400, below: -3_600 });
  });
});

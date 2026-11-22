import {
  rankNearestStaffCandidates,
  EmergencySosSchema,
} from '../../src/helper/emergencySos.helper';

describe('Emergency SOS Dispatch Helper', () => {
  it('validates 1-click SOS payload with optional fields and default source', () => {
    const parsed = EmergencySosSchema.parse({});
    expect(parsed.source).toBe('WEB');
    expect(parsed.serviceTypeCode).toBeUndefined();

    const withCoords = EmergencySosSchema.parse({
      serviceTypeCode: 'AMBULANCE',
      latitude: 31.4504,
      longitude: 73.135,
      emergencyNotes: 'Severe chest pain, need urgent paramedic response',
      source: 'MOBILE',
    });
    expect(withCoords.serviceTypeCode).toBe('AMBULANCE');
    expect(withCoords.source).toBe('MOBILE');
  });

  it('ranks available on-duty staff in same city with matching service closest first', () => {
    const patientLat = 31.4504;
    const patientLng = 73.135;

    const candidates = [
      {
        userId: 'staff-far',
        staffCode: 'STF-001',
        cityId: 'city-1',
        isAvailable: true,
        user: { fullName: 'Far Nurse', phone: '+923001111111' },
        serviceTypes: [{ serviceTypeId: 'svc-ambulance' }],
        lastLat: 31.495,
        lastLng: 73.185,
      },
      {
        userId: 'staff-near',
        staffCode: 'STF-002',
        cityId: 'city-1',
        isAvailable: true,
        user: { fullName: 'Nearest Paramedic', phone: '+923002222222' },
        serviceTypes: [{ serviceTypeId: 'svc-ambulance' }],
        lastLat: 31.456,
        lastLng: 73.141,
      },
      {
        userId: 'staff-off-duty',
        staffCode: 'STF-003',
        cityId: 'city-1',
        isAvailable: false,
        user: { fullName: 'Off Duty Closest', phone: '+923003333333' },
        serviceTypes: [{ serviceTypeId: 'svc-ambulance' }],
        lastLat: 31.451,
        lastLng: 73.136,
      },
    ];

    const ranked = rankNearestStaffCandidates(
      candidates,
      patientLat,
      patientLng,
      'svc-ambulance',
      'city-1',
    );

    expect(ranked).toHaveLength(3);
    expect(ranked[0].userId).toBe('staff-near');
    expect(ranked[0].fullName).toBe('Nearest Paramedic');
    expect(ranked[0].distanceKm).toBeLessThan(ranked[1].distanceKm);
    expect(ranked[0].etaMinutes).toBeGreaterThanOrEqual(2);
    // Off-duty staff ranked last even though geographically closer
    expect(ranked[2].userId).toBe('staff-off-duty');
  });
});

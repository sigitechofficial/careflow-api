import {
  bodyMapLocationLabel,
  bodyMapMarkerDisplay,
  isBodyMapRegionId,
} from './body-map-location-label.util';

describe('body-map location labels (RC16 / BM2 / BM9)', () => {
  it('names the side and the view in plain words', () => {
    expect(
      bodyMapLocationLabel({
        bodyPart: 'Forearm',
        side: 'RIGHT',
        bodyView: 'FRONT',
      }),
    ).toBe('Right forearm (front)');
    expect(
      bodyMapLocationLabel({
        bodyPart: 'Sacrum',
        side: 'CENTRE',
        bodyView: 'BACK',
      }),
    ).toBe('Sacrum (back)');
  });

  it('does not repeat a side the part already names, or a close-up view', () => {
    expect(
      bodyMapLocationLabel({
        bodyPart: 'Left knee',
        side: 'LEFT',
        bodyView: 'FRONT',
      }),
    ).toBe('Left knee (front)');
    expect(
      bodyMapLocationLabel({
        bodyPart: 'Left hand',
        side: 'LEFT',
        bodyView: 'HAND',
      }),
    ).toBe('Left hand');
  });

  it('reads an old id-like part as words', () => {
    expect(
      bodyMapLocationLabel({ bodyPart: 'arm-lower-front', side: 'RIGHT' }),
    ).toBe('Right arm lower front');
  });

  it('never shows a raw region id as the carer detail', () => {
    expect(isBodyMapRegionId('right-arm-lower-front')).toBe(true);
    expect(isBodyMapRegionId('2 cm above the wrist')).toBe(false);
    const m = {
      bodyPart: 'Forearm',
      side: 'RIGHT' as const,
      bodyView: 'FRONT' as const,
    };
    expect(
      bodyMapMarkerDisplay({ ...m, specificLocation: 'right-arm-lower-front' }),
    ).toBe('Right forearm (front)');
    expect(
      bodyMapMarkerDisplay({ ...m, specificLocation: '2 cm above the wrist' }),
    ).toBe('Right forearm (front): 2 cm above the wrist');
  });
});

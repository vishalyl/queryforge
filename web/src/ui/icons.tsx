// The few icons the app needs, drawn for it.
const svg = (d: string, label?: string) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden={label ? undefined : true} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square">
    <path d={d} />
  </svg>
);
export const PlayIcon = () => svg('M5 3 L13 8 L5 13 Z');
export const CloseIcon = () => svg('M3.5 3.5 L12.5 12.5 M12.5 3.5 L3.5 12.5');
export const UploadIcon = () => svg('M8 11 V3 M4.5 6.5 L8 3 L11.5 6.5 M2.5 11 V13.5 H13.5 V11');
export const SoundIcon = ({ on }: { on: boolean }) => svg(on ? 'M2 6 H5 L8.5 3 V13 L5 10 H2 Z M11 5.5 Q12.5 8 11 10.5 M13 4 Q15.5 8 13 12' : 'M2 6 H5 L8.5 3 V13 L5 10 H2 Z M10.5 6 L14 10 M14 6 L10.5 10');
export const WarnIcon = () => svg('M8 2 L15 14 H1 Z M8 6.5 V10 M8 12 V12.2');
export const TickIcon = () => svg('M2.5 8.5 L6.5 12.5 L13.5 3.5');
export const GateIcon = () => svg('M2 14 V3 H14 V14 M2 7 H14 M6 7 V14 M10 7 V14');

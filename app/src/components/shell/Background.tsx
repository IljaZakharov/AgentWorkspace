import type { BackgroundDescriptor } from '@/types/domain';

type BackgroundProps = {
  background: BackgroundDescriptor;
};

export function Background({ background }: BackgroundProps) {
  return (
    <div
      className="background"
      data-testid="background"
      style={{ background: background.css }}
      aria-hidden="true"
    >
      <div className="background__wash" />
    </div>
  );
}

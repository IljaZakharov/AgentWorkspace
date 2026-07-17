import { mockBackgrounds } from '@/data/mockState';
import type { BackgroundDescriptor } from '@/types/domain';

type BackgroundPickerProps = {
  activeId: string;
  onSelect: (background: BackgroundDescriptor) => void;
};

export function BackgroundPicker({ activeId, onSelect }: BackgroundPickerProps) {
  return (
    <section className="panel background-picker" data-testid="background-picker">
      <div className="panel-stack">
        <h2>Background</h2>
        <div className="tabs" role="tablist" aria-label="Background categories">
          {['Textures', 'Gradients', 'Photos', 'Solids'].map((tab, index) => (
            <button className="tab" data-active={String(index === 2)} key={tab} type="button">
              {tab}
            </button>
          ))}
        </div>
        <div className="background-grid">
          {mockBackgrounds.map((background) => (
            <button
              className="background-thumb"
              data-active={String(background.id === activeId)}
              key={background.id}
              type="button"
              onClick={() => onSelect(background)}
            >
              <span className="background-thumb__swatch" style={{ background: background.css }} />
              {background.name}
            </button>
          ))}
        </div>
        <label className="switch-row">
          <span>Dim</span>
          <input type="range" min="0" max="100" defaultValue="18" />
        </label>
        <label className="switch-row">
          <span>Blur</span>
          <input type="range" min="0" max="20" defaultValue="0" />
        </label>
      </div>
    </section>
  );
}

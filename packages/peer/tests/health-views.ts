import { viewSpec, type RowView, type ViewContext } from '../src/deps.ts';

/** The suites' handles on two of the views `modality.ts` registers, made as `grants.ts` makes them. */

/** The band a reading is placed against, as the view takes it. */
export type TargetBand = NonNullable<ViewContext['band']>;

/** The default lines a reading can be past, as the view takes them. */
export type AlertLines = NonNullable<ViewContext['lines']>;

function made(view: string, context: ViewContext): RowView {
  const spec = viewSpec(view);
  if (spec === undefined)
    throw new Error(`the suite did not load the modality that registers \`${view}\``);
  return spec.make(context);
}

export function glucoseBandView(band: TargetBand, lines?: AlertLines): RowView {
  return made('glucose_band', lines === undefined ? { band } : { band, lines });
}

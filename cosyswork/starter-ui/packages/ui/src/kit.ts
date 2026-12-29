/**
 * The components the screens are made of. `dom/kit.tsx` draws them on a page and `phone/kit.tsx` with the
 * phone's own views. To add one, name it here: neither kit compiles until both have it.
 */
type Component<Props> = (props: Props) => any;

export interface Kit {
  /** The whole window, with its title. */
  readonly Screen: Component<{ readonly title: string; readonly children: unknown }>;
  /** Things side by side, going onto a new line when there is no room. */
  readonly Row: Component<{ readonly children: unknown }>;
  /** A part of the screen with a title of its own. */
  readonly Section: Component<{ readonly title: string; readonly children: unknown }>;
  readonly Words: Component<{ readonly text: string; readonly tone?: 'quiet' | 'problem' }>;
  readonly Field: Component<{
    readonly label: string;
    readonly value: string;
    readonly onInput: (value: string) => void;
    /** The person pressed Enter, or Done on the phone's keyboard. */
    readonly onDone: () => void;
  }>;
  readonly Button: Component<{
    readonly label: string;
    /** What it acts on, for someone who hears the screen and cannot see what is beside it. */
    readonly about?: string;
    /** For a button that shows a choice: whether it is the one chosen. */
    readonly chosen?: boolean;
    readonly onPress: () => void;
  }>;
  /** Text to copy and give to someone. */
  readonly Code: Component<{ readonly label: string; readonly text: string }>;
  readonly Check: Component<{ readonly label: string; readonly on: boolean; readonly onChange: () => void }>;
}

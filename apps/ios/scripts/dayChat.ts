/** What the days of `busyDay.ts` are written with. */
export const MACHINES = {
  m5: { name: "MacBook M5", icon: "laptop" },
  m4: { name: "MacBook Pro M4", icon: "laptop" },
  pc: { name: "Desktop", icon: "windows" },
  studio: { name: "Studio", icon: "desktop" },
  build: { name: "build-server", icon: "server" },
  office: { name: "Office", icon: "desktop" },
  travel: { name: "Travel laptop", icon: "laptop" },
} as const;
export type MachineId = keyof typeof MACHINES;

export interface DayChat {
  readonly title: string;
  /** None: a chat without a project. */
  readonly project?: string;
  readonly branch?: string;
  readonly machine: MachineId;
  /** What the agent is asked for; without it the chat is done. */
  readonly asks?: string;
  readonly failed?: true;
  readonly snoozed?: true;
  readonly pullRequest?: {
    readonly number: number;
    readonly state: "open" | "merged";
    readonly draft?: true;
    readonly failing?: true;
  };
  /** Its agent goes on after a reply: the turn is over and the session still runs. */
  readonly goesOn?: true;
  /** Its agent was put to sleep. A node takes the archiving back only of such a chat. */
  readonly asleep?: true;
  /** Sent while it works. */
  readonly queued?: string;
  /** Minutes since its last change, or since it began to work. */
  readonly ago?: number;
  /** The day of its last change, counted back from today. */
  readonly day?: readonly [daysAgo: number, time: string];
  /** Minutes since its last change on a quiet day, when nothing works and nothing waits. */
  readonly quiet?: number;
  /** The title of the chat that delegated it, here or on another machine. */
  readonly parent?: string;
  /** Minutes since it was started, where that is not when it last changed. */
  readonly created?: number;
  /** What a person called its group. */
  readonly groupTitle?: string;
  readonly temporary?: true;
}

export const pr = (
  number: number,
  state: "open" | "merged",
  more: { draft?: true; failing?: true } = {},
) => ({ number, state, ...more }) as const;

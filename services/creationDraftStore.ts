import type {RecoveryStorage} from "./workoutRecovery";

export class InvalidCreationDraft extends Error {}

type Slot = {owner: object; tail: Promise<void>};

/** Serialize reads, writes, and tombstones for each account and draft kind. */
export class CreationDraftStore<T extends object> {
  private slots = new Map<string, Slot>();

  constructor(
    private storage: RecoveryStorage,
    private keyForOwner: (ownerId: string) => string,
    readonly project: (values: T) => T,
    private validate: (values: T, ownerId: string) => void,
  ) {}

  open(ownerId: string, isCurrentSession: () => boolean) {
    const key = this.keyForOwner(ownerId);
    const owner = {};
    const slot = this.slots.get(key) ?? {owner, tail: Promise.resolve()};
    this.slots.set(key, slot);
    slot.owner = owner;
    const current = () => slot.owner === owner && isCurrentSession();
    let generation = 0;
    const serial = <Result,>(operation: () => Promise<Result>) => {
      const result = slot.tail.then(operation);
      slot.tail = result.then(() => {}, () => {});
      return result;
    };
    const write = (values: T | null) => {
      if (!current()) return Promise.resolve();
      if (values) this.validate(values, ownerId);
      const snapshot = JSON.stringify(values
        ? {version: 1, ownerId, state: "draft", values: this.project(values)}
        : {version: 1, ownerId, state: "cleared"});
      const ticket = values ? generation : ++generation;
      return serial(async () => {
        // An already accepted navigation flush precedes the next editor's read.
        if (isCurrentSession() && generation === ticket) await this.storage.setItem(key, snapshot);
      });
    };
    return {
      current, write,
      load: async (): Promise<T | null> => {
        const raw = await serial(async () => current() ? this.storage.getItem(key) : null);
        if (raw === null || !current()) return null;
        try {
          const record = JSON.parse(raw);
          if (record?.version !== 1 || record.ownerId !== ownerId) throw new Error();
          if (record.state === "cleared") return null;
          if (record.state !== "draft") throw new Error();
          this.validate(record.values, ownerId);
          return this.project(record.values);
        } catch {
          throw new InvalidCreationDraft("The stored draft is invalid or uses an unsupported version.");
        }
      },
    };
  }
}

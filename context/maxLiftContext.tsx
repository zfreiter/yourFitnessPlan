import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useRef,
  PropsWithChildren,
} from "react";
import { useAuth } from "./authContext";
import { TrainingMax } from "@/types/interfaces/types";
import { maxLiftService } from "@/services/maxLiftService";
import { useSync } from "./SyncContext";

interface MaxLiftContextType {
  isMaxLiftLoading: boolean;
  sessionKey: number;
  exerciseMaxes: Record<string, TrainingMax>;
  insertMaxLifts: (
    userId: string,
    formData: Record<string, any>,
    touchedFields: Record<string, boolean>,
  ) => Promise<{ success: boolean }>;
}

const emptyMaxes: Record<string, TrainingMax> = {};
const MaxLiftContext = createContext<MaxLiftContextType>({
  isMaxLiftLoading: false,
  sessionKey: 0,
  exerciseMaxes: {},
  insertMaxLifts: async () => ({ success: false }),
});

export function MaxLiftProvider({ children }: PropsWithChildren) {
  const { isLoading, user, sessionKey, isCurrentSession } = useAuth();
  const { isProfileSet, maxRevision } = useSync();
  const isCurrent = useSessionLifetime();
  const owner = user?.id;
  const [record, setRecord] = useState<{ session: number; rows: Record<string, TrainingMax> }>();
  const [isMaxLiftLoading, setMaxLiftLoading] = useState(true);
  const revision = useRef(0);

  async function reload(id: string) {
    const ticket = ++revision.current;
    try {
      const rows = await maxLiftService.getCurrentMaxLifts(id);
      if (isCurrent() && ticket === revision.current) {
        setRecord({ session: sessionKey, rows: Object.fromEntries(rows.filter(row => row.user_id === id)
          .map(row => [row.exercise_name, row])) });
      }
    } catch {
      // Keep the last committed snapshot if a local reload fails.
    } finally {
      if (isCurrent() && ticket === revision.current) setMaxLiftLoading(false);
    }
  }

  const insertMaxLifts: MaxLiftContextType["insertMaxLifts"] = async (id, values, changes) => {
    const current = (key: string) => isCurrent() && key === owner && isCurrentSession(key, sessionKey);
    if (!isProfileSet || !current(id)) return { success: false };
    const result = await maxLiftService.insertMaxLifts(id, values, changes, current);
    if (result.success && current(id)) await reload(id);
    return current(id) ? result : { success: false };
  };

  useEffect(() => {
    if (isLoading || !isProfileSet || !owner) {
      setRecord(undefined);
      setMaxLiftLoading(false);
      return;
    }
    setMaxLiftLoading(true);
    void reload(owner);
    return () => { revision.current++; };
  }, [isLoading, isProfileSet, owner, sessionKey, maxRevision, isCurrent]);

  return (
    <MaxLiftContext.Provider
      value={{
        isMaxLiftLoading,
        sessionKey,
        exerciseMaxes: record?.session === sessionKey ? record.rows : emptyMaxes,
        insertMaxLifts,
      }}
    >
      {children}
    </MaxLiftContext.Provider>
  );
}

export const useMaxLift = () => {
  const context = useContext(MaxLiftContext);
  if (!context) {
    throw new Error("useMaxLift must be used within a MaxLiftProvider");
  }
  return context;
};

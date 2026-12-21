import { createContext, useContext, useMemo, type PropsWithChildren } from "react";
import { format } from "date-fns";
import { workoutTotals } from "@/utils/workoutTotals";
import { useAuth } from "./authContext";
import { useWorkout } from "./workoutContext";

const HomeContext = createContext<ReturnType<typeof workoutTotals> | undefined>(undefined);

export function useHome() {
  const value = useContext(HomeContext);

  if (!value) {
    throw new Error("useHome must be wrapped in a <HomeProvider />");
  }

  return value;
}

export function HomeProvider({ children }: PropsWithChildren) {
  const { workouts } = useWorkout();
  const { user } = useAuth();
  const today = format(new Date(), "yyyy-MM-dd");
  const totals = useMemo(
    () => workoutTotals(workouts, user?.id, today),
    [workouts, user?.id, today],
  );

  return <HomeContext.Provider value={totals}>{children}</HomeContext.Provider>;
}

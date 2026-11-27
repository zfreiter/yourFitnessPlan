import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { useNavigation, usePreventRemove, type NavigationAction } from "@react-navigation/native";
import { useAuth } from "@/context/authContext";
import { useSessionLifetime } from "./useSessionLifetime";
import type { WorkoutSessionContextType } from "@/context/WorkoutSessionContext";

type Dialog = { request: Request; busy: "save" | "discard" | null; onSave: () => void; onContinueEditing: () => void; onDiscard: () => void };

type Request = { action: NavigationAction; scope: object; busy: boolean; waiting: boolean };

export function useWorkoutLeaveGuard(workoutId: string, ownerId: string, session: WorkoutSessionContextType) {
  const navigation = useNavigation();
  const { user, sessionKey } = useAuth();
  const isCurrent = useSessionLifetime();
  const scope = useMemo(() => ({}), [workoutId, ownerId, user?.id, sessionKey]);
  const activeScope = useRef<object | null>(scope);
  activeScope.current = scope;
  const pending = useRef<Request | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const owned = !!user?.id && ownerId === user.id;
  const valid = (request: Request) => owned && isCurrent() && activeScope.current === request.scope && pending.current === request;

  useLayoutEffect(() => {
    activeScope.current = scope;
    pending.current = null;
    setLeaveError(null);
    setDialog(null);
    return () => {
      if (activeScope.current === scope) activeScope.current = null;
      pending.current = null;
    };
  }, [scope]);

  const replay = (request: Request) => {
    if (!valid(request)) return;
    setDialog(null);
    if (!session.canLeave()) {
      pending.current = null;
      setLeaveError("Newer changes remain. Review or save them before leaving.");
      return;
    }
    pending.current = null;
    // Replay the exact blocked action, preserving React Navigation's visited
    // routes metadata. No global bypass of protection for later actions.
    navigation.dispatch(request.action);
  };

  const showDialog = (request: Request) => {
    if (!valid(request)) return;
    request.waiting = false;
    const stay = () => {
      if (valid(request) && !request.busy) { pending.current = null; setDialog(null); }
    };
    const resolve = async (choice: "save" | "discard") => {
      if (!valid(request) || request.busy) return;
      request.busy = true;
      setDialog(current => current?.request === request ? { ...current, busy: choice } : current);
      try {
        const ready = await (choice === "save" ? session.saveForNavigation() : session.discardChanges());
        if (!valid(request)) return;
        if (ready) replay(request);
        else {
          pending.current = null;
          setDialog(null);
          setLeaveError("Changes were not fully saved or discarded. Continue editing or try again.");
        }
      } catch {
        if (valid(request)) {
          pending.current = null;
          setDialog(null);
          setLeaveError("Unable to leave safely. Your changes are still here; try again.");
        }
      }
    };
    setDialog({ request, busy: null,
      onSave: () => { void resolve("save"); },
      onContinueEditing: stay,
      onDiscard: () => { void resolve("discard"); },
    });
  };

  usePreventRemove(owned && (session.hasUnsavedChanges || session.isSaving), ({ data }) => {
    if (!owned || !isCurrent()) return;
    if (Platform.OS === "android" && Keyboard.isVisible()) { Keyboard.dismiss(); return; }
    if (pending.current) return;
    setLeaveError(null);
    const request: Request = { action: data.action, scope, busy: false, waiting: session.isSaving };
    pending.current = request;
    if (session.canLeave()) replay(request);
    else if (!request.waiting) showDialog(request);
  });

  useEffect(() => {
    const request = pending.current;
    if (!request?.waiting || request.busy || session.isSaving || !valid(request)) return;
    if (session.canLeave()) replay(request);
    else showDialog(request);
  });

  return { leaveError, modalProps: {
    visible: !!dialog && owned && dialog.request.scope === scope,
    busy: dialog?.busy ?? null,
    onSave: dialog?.onSave ?? (() => {}),
    onContinueEditing: dialog?.onContinueEditing ?? (() => {}),
    onDiscard: dialog?.onDiscard ?? (() => {}),
  } };
}

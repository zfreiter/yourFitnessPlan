import type {UseFormReturn} from "react-hook-form";
import type {CreateWorkoutForm} from "@/types/interfaces/types";
import {createWorkoutDraftStore} from "@/services/createWorkoutDraft";
import {workoutService} from "@/services/workoutService";
import {useCreationDraft} from "./useCreationDraft";

const hasCommitted = async (ownerId: string, values: CreateWorkoutForm) =>
  !!await workoutService.getWorkoutById(ownerId, values.id);

export function useCreateWorkoutDraft(
  ownerId: string | undefined,
  initial: CreateWorkoutForm,
  {getValues, reset, subscribe}: Pick<UseFormReturn<CreateWorkoutForm>, "getValues" | "reset" | "subscribe">,
) {
  return useCreationDraft(ownerId, initial, createWorkoutDraftStore, hasCommitted, {
    getValues,
    reset,
    subscribe: changed => subscribe({formState: {values: true}, callback: changed}),
  });
}

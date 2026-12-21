import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import {
  createContext,
  useEffect,
  useState,
  ReactNode,
  useContext,
} from "react";
import { ProfileInterface } from "@/types/interfaces/types";
import { useAuth } from "./authContext";
import { profileService, ProfileUpdate } from "@/services/profileService";
import { useSync } from "@/context/SyncContext";

export interface ProfileContextType {
  isLoading: boolean;
  profile: ProfileInterface | null;
  updateProfile: (updatedProfile: ProfileUpdate) => Promise<boolean>;
}

export const ProfileContext = createContext<ProfileContextType | undefined>(
  undefined,
);

export function useProfile(): ProfileContextType {
  const value = useContext(ProfileContext);
  if (process.env.NODE_ENV !== "production") {
    if (!value) {
      throw new Error("useProfile must be wrapped in a <ProfileProvider />");
    }
  }
  return value!;
}

export const ProfileProvider = ({ children }: { children: ReactNode }) => {
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [profile, setProfile] = useState<ProfileInterface | null>(null);
  const { isProfileSet, invalidateProfile } = useSync();
  const { user, sessionKey, isLoading: isAuthLoading } = useAuth();
  const isCurrent = useSessionLifetime();

  async function updateProfile(
    updatedProfile: ProfileUpdate,
  ): Promise<boolean> {
    const response = await profileService.updateProfile(updatedProfile);

    if (response && isCurrent()) {
      setProfile(updatedProfile as ProfileInterface);
    }

    return response;
  }

  useEffect(() => {
    setProfile(null);
    if (!isProfileSet || !user) { setIsLoading(false); return; }
    setIsLoading(true);
    let active = true;

    const loadProfile = async () => {
      try {
        // 1. Try local SQLite cache first
        const cached = await profileService.getProfile(user.id);
        if (!active || !isCurrent()) return;

        if (cached !== null) {
          console.log("Loaded profile from cache");
          setProfile(cached);
        } else {
          console.log("No cached profile found, fetching from Supabase...");
          // 2. Fall back to Supabase
          const data = await profileService.fetchAndCacheProfile(user.id);
          if (!active || !isCurrent()) return;
          if (data) setProfile(data);
          else invalidateProfile();
        }
      } catch (error: unknown) {
        console.log("Error in ProfileContext ", error);
      } finally {
        console.log("Profile loading complete, setting isLoading to false");
        if (active && isCurrent()) setIsLoading(false);
      }
    };

    loadProfile();
    return () => { active = false; };
  }, [user, isProfileSet, sessionKey, isCurrent]);

  return (
    <ProfileContext.Provider value={{ isLoading, profile: user && profile?.id === user.id ? profile : null, updateProfile }}>
      {children}
    </ProfileContext.Provider>
  );
};

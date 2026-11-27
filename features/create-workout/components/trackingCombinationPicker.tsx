import {Pressable, Text, View} from "react-native";
import {useColorTheme} from "@/context/colorThemeContext";
import type {Exercise, ValidUnit} from "@/types/interfaces/types";
import {catalogTrackingCombinations, sameTrackingUnits} from "@/utils/exerciseTracking";

export function TrackingCombinationPicker({exercise, name, selected, onChange, editing = false}: {
  exercise?: Exercise;
  name: string;
  selected?: readonly ValidUnit[];
  onChange: (units: ValidUnit[]) => void;
  editing?: boolean;
}) {
  const {theme} = useColorTheme();
  const combinations = catalogTrackingCombinations(exercise);
  const text = {color: theme.color.textPrimary};
  if (!combinations.length) return <Text accessibilityLiveRegion="polite" style={text}>Tracking options are unavailable for {name}.</Text>;
  if (combinations.length === 1 && (!editing || sameTrackingUnits(selected, combinations[0]))) return null;
  return <View style={{gap: 6}}>
    <Text style={text}>Tracking for {name}</Text>
    <View accessibilityRole="radiogroup" style={{flexDirection: "row", flexWrap: "wrap", gap: 6}}>
      {combinations.map(units => {
        const label = units.join(" + ");
        const checked = sameTrackingUnits(selected, units);
        return <Pressable key={label} accessibilityRole="radio" accessibilityLabel={`${name}: ${label}`}
          accessibilityState={{checked}} onPress={() => onChange(units)}
          style={{minHeight: 44, justifyContent: "center", paddingHorizontal: 8, borderRadius: 6,
            borderWidth: 1, borderColor: theme.color.border, backgroundColor: checked ? theme.color.accent : theme.color.surface2}}>
          <Text style={{color: checked ? theme.color.textOnAccent : theme.color.textPrimary}}>{label}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

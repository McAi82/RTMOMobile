// rtmo-mobile/src/components/CenteredSelect.tsx
import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TouchableWithoutFeedback,
  Modal,
  FlatList,
  type ListRenderItemInfo,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

export interface SelectOption {
  label: string;
  value: string;
}

interface CenteredSelectProps {
  label?: string;
  placeholder?: string;
  title?: string;
  value: string | null | undefined;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
}

const CenteredSelect: React.FC<CenteredSelectProps> = ({
  label,
  placeholder = "Select",
  title,
  value,
  options,
  onChange,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);

  const renderItem = ({
    item,
  }: ListRenderItemInfo<SelectOption>): React.ReactElement => {
    const isSelected = item.value === value;
    return (
      <TouchableOpacity
        style={[styles.item, isSelected && styles.itemSelected]}
        activeOpacity={0.7}
        onPress={() => {
          onChange(item.value);
          setOpen(false);
        }}
        accessibilityRole="radio"
        accessibilityState={{ selected: isSelected }}
      >
        <Text style={[styles.itemText, isSelected && styles.itemTextSelected]}>
          {item.label}
        </Text>
        {isSelected ? (
          <Ionicons name="checkmark-circle" size={22} color="#16233F" />
        ) : null}
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.wrap}>
      {label ? <Text style={styles.label}>{label}</Text> : null}

      <TouchableOpacity
        style={[styles.field, disabled && styles.fieldDisabled]}
        onPress={() => setOpen(true)}
        disabled={disabled}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={label || placeholder}
      >
        <Text
          style={[styles.fieldText, !selected && styles.fieldPlaceholder]}
          numberOfLines={1}
        >
          {selected ? selected.label : placeholder}
        </Text>
        <Ionicons name="chevron-down" size={18} color="#64748B" />
      </TouchableOpacity>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.overlay}>
          <TouchableWithoutFeedback onPress={() => setOpen(false)}>
            <View style={styles.backdrop} />
          </TouchableWithoutFeedback>

          <View style={styles.dialog}>
            <View style={styles.dialogHeader}>
              <Text style={styles.dialogTitle}>
                {title || label || placeholder}
              </Text>
              <TouchableOpacity
                onPress={() => setOpen(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={24} color="#1F2937" />
              </TouchableOpacity>
            </View>

            <FlatList
              data={options}
              keyExtractor={(o) => o.value}
              renderItem={renderItem}
              style={styles.list}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { marginBottom: 16 },
  label: {
    fontSize: 14,
    fontWeight: "500",
    marginBottom: 6,
    color: "#374151",
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 48,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    backgroundColor: "#ffffff",
  },
  fieldDisabled: { opacity: 0.5 },
  fieldText: { flex: 1, fontSize: 15, color: "#1F2937", marginRight: 8 },
  fieldPlaceholder: { color: "#94A3B8" },

  overlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(22,35,63,0.55)",
  },
  backdrop: { ...StyleSheet.absoluteFillObject },
  dialog: {
    width: "85%",
    maxHeight: "70%",
    backgroundColor: "#ffffff",
    borderRadius: 16,
    overflow: "hidden",
  },
  dialogHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#E9ECF2",
  },
  dialogTitle: { fontSize: 18, fontWeight: "700", color: "#16233F" },
  list: { flexGrow: 0 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#F5F6F8",
  },
  itemSelected: { backgroundColor: "#E9ECF2" },
  itemText: { fontSize: 15, color: "#1F2937" },
  itemTextSelected: { fontWeight: "700", color: "#16233F" },
});

export default CenteredSelect;
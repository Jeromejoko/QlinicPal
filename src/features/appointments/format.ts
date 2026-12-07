import type { AppointmentStatus } from "./api";

export const STATUS_TONE: Record<AppointmentStatus, "brand" | "success" | "neutral" | "danger"> = {
  booked: "brand",
  checked_in: "success",
  cancelled: "neutral",
  no_show: "danger",
};

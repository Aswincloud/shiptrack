export interface ClientWatch {
  id: string;
  email: string;
  carrier: string;
  trackingNumber: string;
  label: string | null;
  status: string;
  lastKnownStatus: string | null;
  // Newest scan's wording, for the status label (null before any scan).
  lastEventDescription: string | null;
  estimatedDelivery: string | null;
  lastPolledAt: number | null;
  // That check got no usable answer; the next one comes later than usual.
  lastCheckFailed?: boolean;
  createdAt: number;
  completedAt: number | null;
  pollIntervalSeconds: number;
}

export interface AdminUser {
  id: string;
  email: string;
  email_verified: number;
  is_admin: number;
  created_at: number;
  watch_count: number;
  watches_created: number;
  phone: string | null;
  phone_verified_at: number | null;
  whatsapp_opt_in: number;
}

// A watch with no owning account: requested by a signed-out visitor from a
// track page, or registered through the ADMIN_TOKEN curl flow.
export interface AdminWatchRequest {
  id: string;
  email: string; // '' for WhatsApp-only guest watches
  phone: string | null;
  carrier: string;
  tracking_number: string;
  label: string | null;
  status: string;
  last_known_status: string | null;
  last_event_description: string | null;
  created_at: number;
  confirmed_at: number | null;
  last_polled_at: number | null;
  admin_hidden_at: number | null;
}

export interface CarrierOption {
  id: string;
  name: string;
  privateOnly?: boolean;
}

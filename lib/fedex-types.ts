export interface FedExOriginAddress {
    company_name: string;
    contact_name: string;
    contact_phone: string;
    contact_email: string;
    tax_id?: string;
    line_1: string;
    line_2?: string;
    city: string;
    postal_code: string;
    country_alpha2: string; // Always TR (Istanbul)
}

export interface FedExDefaults {
    length_cm: number;
    width_cm: number;
    height_cm: number;
    weight_kg: number;
    hs_code: string;
    origin_country_alpha2: string;
    incoterms: "DAP" | "DDP";
    pickup_type: "DROPOFF_AT_FEDEX_LOCATION" | "USE_SCHEDULED_PICKUP" | "CONTACT_FEDEX_TO_SCHEDULE";
    label_stock: "PAPER_4X6" | "PAPER_85X11_TOP_HALF_LABEL";
    etd_enabled: boolean;
}

export interface FedExStoredConfig {
    mode: "sandbox" | "production";
    clientId: string;
    clientSecret: string;
    accountNumber: string;
    origin: FedExOriginAddress;
    defaults: FedExDefaults;
}

export interface FedExDestinationInput {
    contact_name: string;
    company_name?: string;
    contact_phone: string;
    contact_email?: string;
    line_1: string;
    line_2?: string;
    city: string;
    state?: string;
    postal_code: string;
    country_alpha2: string;
    residential?: boolean;
}

export interface FedExCommodityInput {
    description: string;
    hs_code: string;
    origin_country_alpha2: string;
    quantity: number;
    declared_currency: string;
    declared_customs_value: number; // unit price
    sku?: string;
}

export interface FedExRateOption {
    service_type: string;
    service_name: string;
    rate_type: string;
    total_charge: number;
    currency: string;
    delivery_date: string | null;
    transit_time: string | null;
    is_cheapest: boolean;
}

export const DEFAULT_FEDEX_ORIGIN: FedExOriginAddress = {
    company_name: "Wallpapermarkt / DKM",
    contact_name: "Mesut Sogutlu",
    contact_phone: "+905550000000",
    contact_email: "info@wallpapermarkt.com",
    tax_id: "",
    line_1: "",
    line_2: "",
    city: "Antalya",
    postal_code: "07000",
    country_alpha2: "TR",
};

export const DEFAULT_FEDEX_DEFAULTS: FedExDefaults = {
    length_cm: 112,
    width_cm: 9,
    height_cm: 9,
    weight_kg: 1.5,
    hs_code: "48142000",
    origin_country_alpha2: "TR",
    incoterms: "DAP",
    pickup_type: "USE_SCHEDULED_PICKUP",
    label_stock: "PAPER_4X6",
    etd_enabled: true,
};

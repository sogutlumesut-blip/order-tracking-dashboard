export interface EasyshipOriginAddress {
    id: string;
    label: string;
    enabled: boolean;
    company_name: string;
    contact_name: string;
    contact_phone: string;
    contact_email: string;
    line_1: string;
    line_2?: string;
    city: string;
    state?: string;
    postal_code: string;
    country_alpha2: string;
}

export interface EasyshipDefaults {
    default_origin_id: string;
    length_cm: number;
    width_cm: number;
    height_cm: number;
    weight_kg: number;
    hs_code: string;
    origin_country_alpha2: string;
    incoterms: "DDU" | "DDP";
    category: string;
    label_size: "4x6" | "A4";
}

export interface EasyshipStoredConfig {
    apiToken: string;
    origins: EasyshipOriginAddress[];
    defaults: EasyshipDefaults;
}

export interface EasyshipAddressInput {
    company_name?: string;
    contact_name: string;
    contact_phone: string;
    contact_email?: string;
    line_1: string;
    line_2?: string;
    city: string;
    state?: string;
    postal_code: string;
    country_alpha2: string;
}

export interface EasyshipParcelItemInput {
    description: string;
    hs_code: string;
    origin_country_alpha2: string;
    quantity: number;
    declared_currency: string;
    declared_customs_value: number;
    sku?: string;
    category?: string;
}

export interface EasyshipRateOption {
    courier_service_id: string;
    courier_name: string;
    service_name: string;
    full_description: string;
    total_charge: number;
    shipment_charge: number;
    import_tax_charge: number;
    import_duty_charge: number;
    currency: string;
    min_delivery_time: number | null;
    max_delivery_time: number | null;
    is_cheapest: boolean;
    is_fastest: boolean;
    is_best_value: boolean;
    logo_url: string | null;
    incoterms: string;
}

export const DEFAULT_EASYSHIP_ORIGINS: EasyshipOriginAddress[] = [
    {
        id: "tr",
        label: "Türkiye Deposu (Varsayılan)",
        enabled: true,
        company_name: "Wallpapermarkt / DKM",
        contact_name: "Mesut Sogutlu",
        contact_phone: "+905550000000",
        contact_email: "info@wallpapermarkt.com",
        line_1: "",
        line_2: "",
        city: "Istanbul",
        state: "Istanbul",
        postal_code: "34000",
        country_alpha2: "TR",
    },
    {
        id: "us",
        label: "ABD Deposu (Opsiyonel)",
        enabled: false,
        company_name: "Wallpapermarkt US",
        contact_name: "Warehouse Team",
        contact_phone: "+10000000000",
        contact_email: "info@wallpapermarkt.com",
        line_1: "",
        line_2: "",
        city: "",
        state: "",
        postal_code: "",
        country_alpha2: "US",
    },
];

export const DEFAULT_EASYSHIP_DEFAULTS: EasyshipDefaults = {
    default_origin_id: "tr",
    length_cm: 65,
    width_cm: 12,
    height_cm: 12,
    weight_kg: 1.5,
    hs_code: "48142000",
    origin_country_alpha2: "TR",
    incoterms: "DDU",
    category: "home_decor",
    label_size: "4x6",
};

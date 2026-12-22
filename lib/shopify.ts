import crypto from 'crypto';
import { db } from './prisma';
import { parseTurkishCityAndDistrict } from './turkish-cities';

/**
 * Clean Shopify domain string (removes protocol, trailing slashes, whitespace)
 */
export function cleanShopifyDomain(domain?: string | null): string {
    if (!domain) return '';
    let cleaned = domain.trim();
    cleaned = cleaned.replace(/^https?:\/\//i, '');
    cleaned = cleaned.replace(/\/+$/, '');
    return cleaned;
}

/**
 * Verify Shopify Webhook HMAC-SHA256 signature
 */
export function verifyShopifyWebhook(rawBody: string, hmacHeader: string | null, secret?: string | null): boolean {
    if (!secret || secret.trim().length === 0) {
        // If user hasn't set a webhook secret yet, allow the webhook
        return true;
    }
    if (!hmacHeader) {
        return false;
    }

    try {
        const generatedHash = crypto
            .createHmac('sha256', secret.trim())
            .update(rawBody, 'utf8')
            .digest('base64');

        const hashBuffer = Buffer.from(generatedHash);
        const headerBuffer = Buffer.from(hmacHeader);

        if (hashBuffer.length !== headerBuffer.length) {
            return false;
        }

        return crypto.timingSafeEqual(hashBuffer, headerBuffer);
    } catch (err) {
        console.error('[SHOPIFY_WEBHOOK] Error verifying HMAC:', err);
        return false;
    }
}

let cachedStoreTokens: Record<string, { token: string; expiresAt: number }> = {};

/**
 * Resolves effective Access Token:
 * - If already a direct token (starts with shpat_ or shpca_), returns it as-is.
 * - If client_secret or clientId:clientSecret is passed, performs OAuth client_credentials exchange.
 */
export async function getShopifyAccessToken(shopDomain: string, rawTokenOrSecret: string): Promise<string> {
    const cleanToken = rawTokenOrSecret?.trim();
    if (!cleanToken) return '';

    if (cleanToken.startsWith('shpat_') || cleanToken.startsWith('shpca_')) {
        return cleanToken;
    }

    let clientId = 'a8e0dd813c144dfa13a8c060cfec7963';
    let clientSecret = cleanToken;

    if (cleanToken.includes(':')) {
        const parts = cleanToken.split(':');
        clientId = parts[0].trim();
        clientSecret = parts[1].trim();
    }

    const domain = cleanShopifyDomain(shopDomain);
    const cacheKey = `${domain}:${clientId}`;
    const now = Date.now();

    if (cachedStoreTokens[cacheKey] && cachedStoreTokens[cacheKey].expiresAt > now + 60000) {
        return cachedStoreTokens[cacheKey].token;
    }

    try {
        const response = await fetch(`https://${domain}/admin/oauth/access_token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: clientId,
                client_secret: clientSecret,
                grant_type: 'client_credentials',
            }),
        });

        if (response.ok) {
            const data: any = await response.json();
            if (data.access_token) {
                const expiresInMs = (data.expires_in || 86400) * 1000;
                cachedStoreTokens[cacheKey] = {
                    token: data.access_token,
                    expiresAt: now + expiresInMs,
                };
                return data.access_token;
            }
        } else {
            console.warn('[SHOPIFY_OAUTH] Exchange attempt response:', await response.text().catch(() => ''));
        }
    } catch (err: any) {
        console.warn('[SHOPIFY_OAUTH_ERR]', err.message);
    }

    return cleanToken;
}

/**
 * Fetch orders directly from Shopify Admin REST API
 */
export async function fetchShopifyOrders(shopDomain: string, accessToken: string, limit: number = 50) {
    const domain = cleanShopifyDomain(shopDomain);
    if (!domain || !accessToken) {
        throw new Error('Shopify mağaza adresi veya Access Token eksik.');
    }

    const effectiveToken = await getShopifyAccessToken(domain, accessToken);

    const url = `https://${domain}/admin/api/2024-01/orders.json?status=any&limit=${limit}`;
    const response = await fetch(url, {
        headers: {
            'X-Shopify-Access-Token': effectiveToken.trim(),
            'Content-Type': 'application/json',
        },
        cache: 'no-store',
    });

    if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(`Shopify API hatası (HTTP ${response.status}): ${errorText.substring(0, 200)}`);
    }

    const data = await response.json();
    return data.orders || [];
}

/**
 * Helper to normalize string for comparison
 */
function normalizeKey(str: string): string {
    return (str || '')
        .toLowerCase()
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ı/g, 'i')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c')
        .trim();
}

const shopifyProductImageCache = new Map<string, any>();

async function getShopifyProductImage(
    productId: string | number,
    variantId?: string | number,
    options?: { source?: string; shopDomain?: string; accessToken?: string }
): Promise<string | null> {
    const pIdStr = String(productId);
    const vIdStr = variantId ? String(variantId) : null;
    const cacheKey = `${options?.source || 'def'}:${pIdStr}`;

    let productData = shopifyProductImageCache.get(cacheKey);

    if (!productData) {
        let domain = options?.shopDomain;
        let token = options?.accessToken;

        if (!domain || !token) {
            const isStore2 = options?.source === 'shopify_2';
            const settings = await db.systemSetting.findMany({
                where: {
                    key: {
                        in: [
                            'shopify_shop_domain',
                            'shopify_access_token',
                            'shopify_shop_domain_2',
                            'shopify_access_token_2',
                        ],
                    },
                },
            });
            const sMap = settings.reduce((acc, curr) => ({ ...acc, [curr.key]: curr.value }), {} as Record<string, string>);
            domain = isStore2 ? sMap['shopify_shop_domain_2'] : sMap['shopify_shop_domain'];
            token = isStore2 ? sMap['shopify_access_token_2'] : sMap['shopify_access_token'];

            if (!domain || !token) {
                domain = sMap['shopify_shop_domain_2'] || sMap['shopify_shop_domain'];
                token = sMap['shopify_access_token_2'] || sMap['shopify_access_token'];
            }
        }

        if (!domain || !token) return null;

        try {
            const effectiveToken = await getShopifyAccessToken(domain, token);
            const cleanDomain = cleanShopifyDomain(domain);

            const res = await fetch(`https://${cleanDomain}/admin/api/2024-01/products/${pIdStr}.json?fields=id,image,images,variants`, {
                headers: {
                    'X-Shopify-Access-Token': effectiveToken,
                    'Content-Type': 'application/json',
                },
                signal: AbortSignal.timeout(5000),
            });

            if (res.ok) {
                const json = await res.json();
                productData = json.product;
                if (productData) {
                    shopifyProductImageCache.set(cacheKey, productData);
                }
            }
        } catch (err: any) {
            console.warn(`[SHOPIFY] Error fetching product ${pIdStr} image from API:`, err.message);
        }
    }

    if (!productData) return null;

    // 1. If variant has an assigned image, prefer it
    if (vIdStr && Array.isArray(productData.variants) && Array.isArray(productData.images)) {
        const variant = productData.variants.find((v: any) => String(v.id) === vIdStr);
        if (variant && variant.image_id) {
            const vImg = productData.images.find((img: any) => String(img.id) === String(variant.image_id));
            if (vImg?.src) return vImg.src;
        }
    }

    // 2. Primary product image
    if (productData.image?.src) return productData.image.src;
    if (Array.isArray(productData.images) && productData.images[0]?.src) return productData.images[0].src;

    return null;
}

/**
 * Parse line items from Shopify order payload
 */
export async function parseShopifyLineItems(
    lineItems: any[],
    options?: {
        source?: string;
        shopDomain?: string;
        accessToken?: string;
    }
): Promise<any[]> {
    if (!Array.isArray(lineItems)) return [];

    return Promise.all(
        lineItems.map(async (item: any) => {
            const properties: Array<{ name: string; value: any }> = Array.isArray(item.properties)
                ? item.properties
                : [];

            const getProp = (keys: string[], excludeKeys: string[] = []) => {
                const normKeys = keys.map(normalizeKey);
                const normExcludes = excludeKeys.map(normalizeKey);

                // 1. Try exact match first
                let found = properties.find((p: any) => {
                    const pName = normalizeKey(p.name || '');
                    if (normExcludes.some(ex => pName === ex || pName.includes(ex))) return false;
                    return normKeys.includes(pName);
                });

                // 2. Try substring match if no exact match
                if (!found) {
                    found = properties.find((p: any) => {
                        const pName = normalizeKey(p.name || '');
                        if (normExcludes.some(ex => pName === ex || pName.includes(ex))) return false;
                        return normKeys.some(k => pName.includes(k));
                    });
                }

                if (!found) return null;
                let val = found.value;
                if (val && typeof val === 'string') {
                    const srcMatch = val.match(/src=["']([^"']+)["']/i);
                    const hrefMatch = val.match(/href=["']([^"']+)["']/i);
                    if (srcMatch && srcMatch[1]) {
                        val = srcMatch[1].trim();
                    } else if (hrefMatch && hrefMatch[1]) {
                        val = hrefMatch[1].trim();
                    } else {
                        val = val.replace(/<[^>]*>?/gm, '').trim();
                    }
                }
                return val ? String(val) : null;
            };

            // Sample Detection
            const sampleProp = getProp(['numune', 'sample', '_sample']);
            const isSampleOrder = Boolean(
                sampleProp ||
                (item.title && /sample|numune/i.test(item.title)) ||
                (item.sku && /sample|numune/i.test(item.sku))
            );

            // Wallpaper Design Title (for sample orders where item title is "Wallpaper Sample")
            const wallpaperName = getProp(
                ['wallpaper', 'duvar kagidi', 'design', 'desen', 'motif'],
                ['url', 'image', 'resim', 'gorsel', 'material', 'malzeme', 'doku']
            );

            let finalName = item.title || item.name || 'Ürün';
            if (isSampleOrder && wallpaperName && !finalName.toLowerCase().includes(wallpaperName.toLowerCase())) {
                finalName = `${finalName} - ${wallpaperName}`;
            }

            // 1. Dimensions (Boyut / Ölçü)
            let dimensions = getProp(['boyut', 'olculer', 'dimensions', 'ebat', 'size', 'siparis olcusu', 'olcu'], ['wallpaper']);
            if (!dimensions) {
                const width = getProp(['genislik', 'width', 'en'], ['wallpaper']);
                const height = getProp(['yukseklik', 'height', 'boy'], ['wallpaper']);
                const unit = getProp(['birim', 'unit'], ['wallpaper']);
                if (width && height) {
                    const hasUnitAlready = /\b(cm|m|inch|in|mm)\b/i.test(`${width} ${height}`);
                    if (hasUnitAlready) {
                        dimensions = `${width} x ${height}`;
                    } else {
                        dimensions = `${width} x ${height} ${unit || 'cm'}`;
                    }
                }
            }
            // Fallback to variant_title if it contains dimensions
            if (!dimensions && item.variant_title) {
                const dimMatch = item.variant_title.match(/(\d+(?:[.,]\d+)?\s*(?:x|\*|X)\s*\d+(?:[.,]\d+)?(?:\s*(?:cm|m|inch|in|mm))?)/i);
                if (dimMatch) {
                    dimensions = dimMatch[1].trim();
                }
            }

            // 2. Material (Malzeme / Doku)
            // Exclude 'wallpaper' so property "Wallpaper: Pink Textured..." is not matched as material!
            let material = getProp(
                ['malzeme', 'doku', 'kagit turu', 'kagit cinsi', 'material', 'paper type', 'texture', 'pa_doku'],
                ['wallpaper', 'duvar kagidi', 'url', 'image']
            );
            if (!material && item.variant_title && !dimensions) {
                material = item.variant_title;
            }

            // 3. Image URL Resolution
            const isActualImageUrl = (url: string | null): boolean => {
                if (!url) return false;
                const clean = url.split('?')[0].toLowerCase();
                // If it is an HTML product page link (like /products/...), it is not an image
                if (clean.includes('/products/') && !clean.match(/\.(jpg|jpeg|png|webp|gif|svg)$/)) {
                    return false;
                }
                return (
                    clean.endsWith('.jpg') ||
                    clean.endsWith('.jpeg') ||
                    clean.endsWith('.png') ||
                    clean.endsWith('.webp') ||
                    clean.endsWith('.gif') ||
                    clean.endsWith('.svg') ||
                    clean.includes('cdn.shopify.com') ||
                    clean.includes('/cdn/shop/') ||
                    clean.includes('wm-crop')
                );
            };

            const extractCleanUrl = (val: any): string | null => {
                if (!val) return null;
                const str = String(val).trim();
                const imgMatch = str.match(/src=["']([^"']+)["']/i);
                if (imgMatch && imgMatch[1]) {
                    let src = imgMatch[1].trim();
                    if (src.startsWith('//')) src = `https:${src}`;
                    return src;
                }
                const hrefMatch = str.match(/href=["']([^"']+)["']/i);
                if (hrefMatch && hrefMatch[1]) {
                    let href = hrefMatch[1].trim();
                    if (href.startsWith('//')) href = `https:${href}`;
                    return href;
                }
                if (str.startsWith('//')) return `https:${str}`;
                if (str.startsWith('http://') || str.startsWith('https://')) return str;
                // Check if string contains an embedded http(s) URL
                const urlMatch = str.match(/(https?:\/\/[^\s"'<>]+)/i);
                if (urlMatch && urlMatch[1]) {
                    return urlMatch[1].trim();
                }
                return null;
            };

            // --- 6. Cropped Image Resolution (Customer-Selected Crop) ---
            let croppedImage: string | null = null;

            // Priority A: Search all properties for 'wm-crop' in value or name
            for (const p of properties) {
                const valStr = String(p.value || '').trim();
                if (valStr.includes('wm-crop')) {
                    const extracted = extractCleanUrl(valStr);
                    if (extracted && isActualImageUrl(extracted)) {
                        croppedImage = extracted;
                        break;
                    }
                }
            }

            // Priority B: Properties explicitly named for cropped/final image
            if (!croppedImage) {
                const cropProp = properties.find((p: any) => {
                    const pName = normalizeKey(p.name || '');
                    // Exclude coordinate, pixel or position properties like "_crop (x,y,w,h)", "_crop position", "_Kırpma (piksel)"
                    if (pName.includes('(piksel)') || pName.includes('pixel') || pName.includes('(x,y') || pName.includes('position') || pName.includes('coordinate') || pName.includes('(%)')) {
                        return false;
                    }
                    const isCropName = [
                        'final image',
                        'cropped image',
                        'crop image',
                        'kirpilan resim',
                        'kirpilmis resim',
                        'kirpilmis gorsel',
                        'kirpilan gorsel',
                        'kirpilmis',
                        'kirpilan',
                        'kirpma',
                        'cropped_image',
                        'wm-crop',
                        '_crop',
                        'crop',
                    ].some(term => pName.includes(term));

                    if (!isCropName) return false;

                    const extracted = extractCleanUrl(p.value);
                    return extracted && isActualImageUrl(extracted);
                });

                if (cropProp) {
                    croppedImage = extractCleanUrl(cropProp.value);
                }
            }

            // Priority C: Check any property value containing an image URL with 'crop' in it
            if (!croppedImage) {
                for (const p of properties) {
                    const valStr = String(p.value || '').trim();
                    if (valStr.includes('crop') && (valStr.includes('cdn.shopify.com') || valStr.includes('/files/'))) {
                        const extracted = extractCleanUrl(valStr);
                        if (extracted && isActualImageUrl(extracted)) {
                            croppedImage = extracted;
                            break;
                        }
                    }
                }
            }

            // --- Main Image Resolution ---
            let imageSrc: string | null = null;

            // A. Check properties for an explicit design image (e.g. "Tasarım Görseli", "_Design Image", "Wallpaper Image", "Görsel")
            const imageProp = properties.find((p: any) => {
                const pName = normalizeKey(p.name || '');
                // Exclude pixel, coordinate, percent, or crop properties
                if (pName.includes('(piksel)') || pName.includes('pixel') || pName.includes('(x,y') || pName.includes('position') || pName.includes('(%)') || pName.includes('crop') || pName.includes('kirp')) {
                    return false;
                }
                const isImageName = [
                    'tasarim gorseli',
                    'tasarim resmi',
                    'tasarim',
                    'wallpaper image',
                    'design image',
                    'product image',
                    'gorsel',
                    'resim',
                    'image',
                    'picture',
                    'preview',
                ].some(term => pName.includes(term));

                if (!isImageName) return false;

                const extracted = extractCleanUrl(p.value);
                return extracted && isActualImageUrl(extracted);
            });

            if (imageProp) {
                const extracted = extractCleanUrl(imageProp.value);
                if (extracted && isActualImageUrl(extracted)) {
                    imageSrc = extracted;
                }
            }

            // A2. Fallback: Search any property with an image URL that is not the cropped image
            if (!imageSrc) {
                for (const p of properties) {
                    const pName = normalizeKey(p.name || '');
                    if (pName.includes('(piksel)') || pName.includes('pixel') || pName.includes('(%)')) continue;
                    const extracted = extractCleanUrl(p.value);
                    if (extracted && isActualImageUrl(extracted) && extracted !== croppedImage) {
                        imageSrc = extracted;
                        break;
                    }
                }
            }

            // B. If sample order (or no image found yet), pull actual design image from "Wallpaper URL"
            const wallpaperUrlProp = properties.find((p: any) => {
                const pName = normalizeKey(p.name || '');
                const pVal = String(p.value || '').trim();
                return (
                    pName.includes('wallpaper url') ||
                    pName.includes('product url') ||
                    (pVal.includes('/products/') && (pVal.includes('wallpapermarkt.com') || pVal.startsWith('http')))
                );
            });

            if ((!imageSrc || isSampleOrder) && wallpaperUrlProp) {
                let prodUrl = String(wallpaperUrlProp.value || '').trim();
                if (prodUrl) {
                    if (!prodUrl.startsWith('http')) {
                        prodUrl = `https://${prodUrl}`;
                    }
                    try {
                        const cleanUrl = prodUrl.split('?')[0].replace(/\/+$/, '');
                        const jsonUrl = `${cleanUrl}.js`;
                        const res = await fetch(jsonUrl, {
                            headers: { Accept: 'application/json' },
                            signal: AbortSignal.timeout(4000),
                        });
                        if (res.ok) {
                            const prodData = await res.json();
                            let featImg = prodData.featured_image || (Array.isArray(prodData.images) && prodData.images[0]);
                            if (featImg) {
                                if (typeof featImg === 'object' && featImg.src) featImg = featImg.src;
                                if (typeof featImg === 'string') {
                                    if (featImg.startsWith('//')) featImg = `https:${featImg}`;
                                    imageSrc = featImg;
                                }
                            }
                        }
                    } catch (fetchErr) {
                        console.warn('[SHOPIFY] Could not fetch product JSON for sample image:', fetchErr);
                    }
                }
            }

            // C. Fallback to Shopify line item's default image (if not set or for non-sample products)
            if (!imageSrc) {
                const defaultImg = item.image?.src || (Array.isArray(item.images) && item.images[0]?.src);
                if (defaultImg) {
                    const extracted = extractCleanUrl(defaultImg);
                    if (extracted && isActualImageUrl(extracted)) {
                        imageSrc = extracted;
                    }
                }
            }

            // C2. Fallback to Shopify Admin API product image if item has product_id
            if (!imageSrc && item.product_id) {
                try {
                    const prodImg = await getShopifyProductImage(item.product_id, item.variant_id, options);
                    if (prodImg && isActualImageUrl(prodImg)) {
                        imageSrc = prodImg;
                    }
                } catch (e: any) {
                    console.warn(`[SHOPIFY] Could not fetch product image for ${item.product_id}:`, e.message);
                }
            }

            // D. Fallback placeholder
            if (!imageSrc) {
                imageSrc = 'https://placehold.co/600x400?text=Shopify+Urun';
            }

            // E. If customer has a cropped image, make sure it is prioritized as the primary visual on cards!
            if (croppedImage) {
                // Secondary visual can be the flat design or product image
                if (imageSrc && imageSrc !== croppedImage) {
                    imageSrc = `${croppedImage}|${imageSrc}`;
                } else {
                    imageSrc = croppedImage;
                }
            }

            // 4. Custom File / Cloud Link / Product Link
            let customFileUrl = getProp(['ozel url', 'dosya linki', 'file link', 'drive link', 'link', 'siparis dosyasi', 'cloud link', 'wallpaper url', 'product url']);
            if (!customFileUrl) {
                const linkProp = properties.find((p: any) => {
                    const pName = normalizeKey(p.name || '');
                    if (pName.includes('crop') || pName.includes('image') || pName.includes('resim')) return false;
                    const val = String(p.value || '').trim();
                    return (val.startsWith('http://') || val.startsWith('https://')) && !val.includes('wm-crop');
                });
                if (linkProp) {
                    customFileUrl = extractCleanUrl(linkProp.value);
                }
            }

            // 5. Product Note / Personalization
            const productNote = getProp(['urun notu', 'not', 'note', 'ozellestirme', 'personalization', 'custom text', 'yazi']);

            // 7. Sample Info
            const sampleData = sampleProp || (isSampleOrder ? '1' : null);

            return {
                name: finalName,
                sku: item.sku || (item.product_id ? String(item.product_id) : null),
                quantity: Number(item.quantity) || 1,
                image_src: imageSrc,
                url: customFileUrl,
                material: material,
                dimensions: dimensions,
                productNote: productNote,
                sampleData: sampleData,
                croppedImage: croppedImage,
            };
        })
    );
}

export interface ShopifyStoreConfig {
    storeId?: '1' | '2' | string;
    storeName?: string;
    source?: string;
    barcodePrefix?: string;
    shopDomain?: string;
}

/**
 * Process and upsert a Shopify order into the database
 */
export async function upsertShopifyOrder(shopifyOrder: any, storeConfig?: ShopifyStoreConfig) {
    if (!shopifyOrder || !shopifyOrder.id) {
        throw new Error('Geçersiz Shopify sipariş verisi.');
    }

    const source = storeConfig?.source || 'shopify';
    const barcodePrefix = storeConfig?.barcodePrefix || (source === 'shopify_2' ? 'SHOP2-' : 'SHOP-');
    const storeDisplayName = storeConfig?.storeName || (source === 'shopify_2' ? 'Shopify 2' : 'Shopify');

    const orderId = String(shopifyOrder.id);
    const orderNumber = String(shopifyOrder.order_number || shopifyOrder.name?.replace('#', '') || orderId);
    const externalId = orderNumber;
    const barcode = `${barcodePrefix}${orderNumber}`;

    // Determine initial status column based on store:
    // Store 1 (source='shopify') -> Bekliyor (PrintMarkt) ('pending_pm')
    // Store 2 (source='shopify_2') -> Bekliyor (DKM) ('pending_woo')
    const statuses = await db.statusColumn.findMany({ orderBy: { order: 'asc' } });
    let defaultStatus = source === 'shopify_2' ? 'pending_woo' : 'pending_pm';

    if (source === 'shopify_2') {
        const dkmColumn = statuses.find(s =>
            s.id === 'pending_woo' ||
            s.title.toLowerCase().includes('dkm')
        );
        if (dkmColumn) {
            defaultStatus = dkmColumn.id;
        } else if (statuses.length > 0) {
            defaultStatus = statuses[0].id;
        }
    } else {
        const pmColumn = statuses.find(s =>
            s.id === 'pending_pm' ||
            s.title.toLowerCase().includes('printmarkt')
        );
        if (pmColumn) {
            defaultStatus = pmColumn.id;
        } else if (statuses.length > 0) {
            defaultStatus = statuses[0].id;
        }
    }

    // Customer & Address Info
    const shipping = shopifyOrder.shipping_address;
    const billing = shopifyOrder.billing_address;
    const customerObj = shopifyOrder.customer;

    const shippingName = shipping?.name || `${shipping?.first_name || ''} ${shipping?.last_name || ''}`.trim();
    const billingName = billing?.name || `${billing?.first_name || ''} ${billing?.last_name || ''}`.trim();
    const customerObjName = `${customerObj?.first_name || ''} ${customerObj?.last_name || ''}`.trim();

    const customer = shippingName || billingName || customerObjName || 'Misafir Müşteri';
    const phone = shipping?.phone || billing?.phone || customerObj?.phone || '';
    const email = shopifyOrder.email || customerObj?.email || billing?.email || '';

    const addrObj = shipping || billing;
    const countryCode = String(addrObj?.country_code || '').trim().toUpperCase();
    const isInternational = source === 'shopify' || (countryCode.length > 0 && countryCode !== 'TR');

    let address = '';
    let city = '';

    if (isInternational) {
        const streetParts: string[] = [];
        if (addrObj?.company && String(addrObj.company).trim() && String(addrObj.company).trim().toLowerCase() !== customer.toLowerCase()) {
            streetParts.push(String(addrObj.company).trim());
        }
        if (addrObj?.address1) streetParts.push(String(addrObj.address1).trim());
        if (addrObj?.address2) streetParts.push(String(addrObj.address2).trim());
        const streetLine = streetParts.join(', ');

        const regionParts: string[] = [];
        if (addrObj?.city) regionParts.push(String(addrObj.city).trim());
        const provinceStr = String(addrObj?.province || addrObj?.province_code || '').trim();
        if (provinceStr && provinceStr.toLowerCase() !== String(addrObj?.city || '').trim().toLowerCase()) {
            regionParts.push(provinceStr);
        }
        if (addrObj?.zip) regionParts.push(String(addrObj.zip).trim());
        const countryStr = String(addrObj?.country || countryCode || '').trim();
        if (countryStr) {
            regionParts.push(countryCode && countryStr.toUpperCase() !== countryCode ? `${countryStr} (${countryCode})` : countryStr);
        }

        city = regionParts.join(', ');
        address = [streetLine, city].filter(Boolean).join('\n');
    } else {
        const addressParts: string[] = [];
        if (addrObj?.address1) addressParts.push(String(addrObj.address1).trim());
        if (addrObj?.address2) addressParts.push(String(addrObj.address2).trim());
        address = addressParts.join(', ');

        const rawCityStr = [addrObj?.city, addrObj?.province].filter(Boolean).map(s => String(s).trim()).join(' ');
        const parsedLoc = parseTurkishCityAndDistrict(rawCityStr, address);
        city = parsedLoc.formattedCity;
    }

    // Total Amount & Currency
    const currency = shopifyOrder.currency || 'USD';
    const totalAmount = shopifyOrder.total_price || shopifyOrder.current_total_price || '0';
    let totalFormatted = `${totalAmount} ${currency}`;
    if (currency === 'USD') totalFormatted = `$${totalAmount}`;
    else if (currency === 'EUR') totalFormatted = `€${totalAmount}`;
    else if (currency === 'TRY') totalFormatted = `${totalAmount} ₺`;

    // Notes
    const note = shopifyOrder.note || null;

    // Payment method
    let paymentMethod = 'Shopify';
    if (Array.isArray(shopifyOrder.payment_gateway_names) && shopifyOrder.payment_gateway_names.length > 0) {
        paymentMethod = shopifyOrder.payment_gateway_names.join(', ');
    } else if (shopifyOrder.financial_status) {
        paymentMethod = `Shopify (${shopifyOrder.financial_status})`;
    }

    // Tax Info from note_attributes if present
    let taxNumber: string | null = null;
    let taxOffice: string | null = null;
    if (Array.isArray(shopifyOrder.note_attributes)) {
        const taxNumAttr = shopifyOrder.note_attributes.find((a: any) =>
            ['tc', 'tckn', 'vkn', 'vergi_no', 'tax_id', 'tax_number', 'tc_kimlik'].includes(normalizeKey(a.name || ''))
        );
        if (taxNumAttr?.value) taxNumber = String(taxNumAttr.value).trim();

        const taxOffAttr = shopifyOrder.note_attributes.find((a: any) =>
            ['vergi_dairesi', 'tax_office'].includes(normalizeKey(a.name || ''))
        );
        if (taxOffAttr?.value) taxOffice = String(taxOffAttr.value).trim();
    }

    // Line items
    const parsedItems = await parseShopifyLineItems(shopifyOrder.line_items || [], {
        source,
        shopDomain: storeConfig?.shopDomain,
    });

    // Labels
    let labels: string[] = ['Shopify'];
    if (source === 'shopify_2') {
        labels.push(storeDisplayName);
    }
    labels.push('Yeni');
    const financialStatus = shopifyOrder.financial_status;
    const isFailedPayment = financialStatus === 'voided' || financialStatus === 'refunded';
    if (isFailedPayment) {
        labels.push('Ödeme Başarısız');
    } else if (financialStatus === 'pending') {
        labels.push('Ödeme Bekleniyor');
    }

    // Check if order already exists (idempotency by source+externalId or barcode)
    const existingOrder = await db.order.findFirst({
        where: {
            OR: [
                { source: source, externalId: externalId },
                { barcode: barcode },
            ],
        },
    });

    if (existingOrder) {
        // Preserve local labels
        let existingLabels: string[] = [];
        try {
            const parsed = typeof existingOrder.labels === 'string' ? JSON.parse(existingOrder.labels) : existingOrder.labels;
            existingLabels = Array.isArray(parsed) ? parsed : [];
        } catch {
            existingLabels = [];
        }

        let finalLabels = Array.from(new Set([...existingLabels, ...labels]));
        // If payment is now paid, remove 'Ödeme Başarısız' and 'Ödeme Bekleniyor'
        if (financialStatus === 'paid') {
            finalLabels = finalLabels.filter(l => l !== 'Ödeme Başarısız' && l !== 'Ödeme Bekleniyor');
        }

        const localLabelsStr = typeof existingOrder.labels === 'string' ? existingOrder.labels : JSON.stringify(existingOrder.labels || []);
        const finalLabelsStr = JSON.stringify(finalLabels);
        const hasLabelChange = localLabelsStr !== finalLabelsStr;
        const hasTotalChange = existingOrder.total !== totalFormatted;
        const hasMeaningfulChange = hasLabelChange || hasTotalChange;

        // For international Shopify orders, automatically repair previously mangled Turkish-parsed city/incomplete address
        const existingCity = existingOrder.city || '';
        const existingAddr = existingOrder.address || '';
        const needsInternationalAddressHeal = Boolean(
            isInternational &&
            address &&
            city &&
            (
                existingCity.includes(' / ') ||
                (addrObj?.zip && !existingCity.includes(String(addrObj.zip).trim())) ||
                (addrObj?.country && !existingCity.toLowerCase().includes(String(addrObj.country).trim().toLowerCase())) ||
                !existingAddr.includes('\n')
            )
        );

        const updateData: any = {
            customer: existingOrder.customer || customer,
            phone: existingOrder.phone || phone,
            email: existingOrder.email || email,
            address: needsInternationalAddressHeal ? address : (existingOrder.address || address),
            city: needsInternationalAddressHeal ? city : (existingOrder.city || city),
            total: totalFormatted,
            paymentMethod,
            taxNumber: taxNumber || existingOrder.taxNumber,
            taxOffice: taxOffice || existingOrder.taxOffice,
            labels: JSON.stringify(finalLabels),
            updatedAt: hasMeaningfulChange ? new Date() : existingOrder.updatedAt,
        };

        if (note && !existingOrder.note) {
            updateData.note = note;
        }

        await db.order.update({
            where: { id: existingOrder.id },
            data: updateData,
        });

        if (hasMeaningfulChange) {
            await db.orderActivity.create({
                data: {
                    orderId: existingOrder.id,
                    author: `${storeDisplayName} Webhook`,
                    action: 'ORDER_SYNC',
                    details: `${storeDisplayName} siparişi (#${externalId}) güncellendi. Finansal Durum: ${financialStatus || 'bilinmiyor'}`,
                },
            });
        }

        return { success: true, isNew: false, order: existingOrder };
    }

    // Create New Order
    const newOrder = await db.order.create({
        data: {
            customer,
            phone,
            email,
            address,
            city,
            total: totalFormatted,
            status: defaultStatus,
            date: new Date(shopifyOrder.created_at || Date.now()),
            updatedAt: new Date(shopifyOrder.updated_at || Date.now()),
            note,
            labels: JSON.stringify(labels),
            barcode: barcode,
            paymentMethod,
            hasNotification: true, // Trigger audio/badge notification
            source: source,
            externalId: externalId,
            taxNumber,
            taxOffice,
            items: {
                create: parsedItems,
            },
        },
    });

    // Add activity log
    await db.orderActivity.create({
        data: {
            orderId: newOrder.id,
            author: storeDisplayName,
            action: 'ORDER_CREATE',
            details: `${storeDisplayName} üzerinden #${externalId} numaralı yeni sipariş sisteme eklendi.`,
        },
    });

    // Not auto-generating DHL or fulfilling on order creation;
    // DHL label generation and Shopify fulfillment occur when cargo label is explicitly created.

    return { success: true, isNew: true, order: newOrder };
}

/**
 * Fulfill an order in Shopify and attach cargo tracking number
 */
export async function fulfillShopifyOrder(
    orderId: number,
    options?: {
        trackingNumber?: string;
        company?: string;
        trackingUrl?: string;
        notifyCustomer?: boolean;
        allowWithoutTracking?: boolean;
    }
) {
    try {
        const order = await db.order.findUnique({
            where: { id: orderId },
            include: { items: true },
        });

        if (!order) {
            return { error: 'Sipariş bulunamadı.' };
        }

        const isStore2 = order.source === 'shopify_2';
        const isStore1 = order.source === 'shopify';

        if (!isStore1 && !isStore2) {
            return { error: 'Bu sipariş bir Shopify siparişi değil.' };
        }

        const settings = await db.systemSetting.findMany({
            where: {
                key: {
                    in: [
                        'shopify_shop_domain',
                        'shopify_access_token',
                        'shopify_shop_domain_2',
                        'shopify_access_token_2',
                    ],
                },
            },
        });
        const settingsMap = settings.reduce((acc, curr) => ({ ...acc, [curr.key]: curr.value }), {} as Record<string, string>);

        const domain = isStore2 ? settingsMap['shopify_shop_domain_2'] : settingsMap['shopify_shop_domain'];
        const token = isStore2 ? settingsMap['shopify_access_token_2'] : settingsMap['shopify_access_token'];

        if (!domain || !token) {
            return { error: 'Shopify mağaza bağlantı bilgileri eksik.' };
        }

        // Ignore raw ZPL barcode strings (^XA...) when resolving tracking number
        const rawCandidates = [
            options?.trackingNumber,
            order.cargoTrackingNumber,
            order.trackingNumber,
            order.cargoBarcode,
        ];
        const trackingNumber =
            rawCandidates
                .map((v) => (typeof v === 'string' ? v.trim() : ''))
                .find((v) => v.length > 0 && !v.startsWith('^XA')) || '';

        if (!trackingNumber && !options?.allowWithoutTracking) {
            return { error: 'Kargo takip numarası veya barkod bulunamadı.' };
        }

        const effectiveToken = await getShopifyAccessToken(domain, token);
        const cleanDomain = cleanShopifyDomain(domain);

        // 1. Find the Shopify order by externalId or name
        let shopifyOrderId = order.externalId;
        let orderData: any = null;

        if (shopifyOrderId) {
            try {
                const getOrderRes = await fetch(`https://${cleanDomain}/admin/api/2024-01/orders/${shopifyOrderId}.json`, {
                    headers: {
                        'X-Shopify-Access-Token': effectiveToken,
                        'Content-Type': 'application/json',
                    },
                });
                if (getOrderRes.ok) {
                    const json = await getOrderRes.json();
                    orderData = json.order;
                }
            } catch {}

            if (!orderData) {
                // Try searching by order name (e.g. #1008 or 1008)
                const searchName = encodeURIComponent(`#${shopifyOrderId}`);
                const searchRes = await fetch(`https://${cleanDomain}/admin/api/2024-01/orders.json?status=any&name=${searchName}`, {
                    headers: {
                        'X-Shopify-Access-Token': effectiveToken,
                        'Content-Type': 'application/json',
                    },
                });
                if (searchRes.ok) {
                    const searchJson = await searchRes.json();
                    if (Array.isArray(searchJson.orders) && searchJson.orders.length > 0) {
                        orderData = searchJson.orders[0];
                    }
                }
            }
        }

        if (!orderData || !orderData.id) {
            return { error: `Shopify üzerinde #${order.externalId} siparişi bulunamadı.` };
        }

        shopifyOrderId = String(orderData.id);

        // 2. Fetch Fulfillment Orders
        const foRes = await fetch(`https://${cleanDomain}/admin/api/2024-01/orders/${shopifyOrderId}/fulfillment_orders.json`, {
            headers: {
                'X-Shopify-Access-Token': effectiveToken,
                'Content-Type': 'application/json',
            },
        });

        if (!foRes.ok) {
            const errBody = await foRes.text();
            console.error('[SHOPIFY_FULFILL_ERR] Failed to fetch fulfillment orders:', errBody);
            return { error: `Shopify Kargo İzin Hatası: ${errBody}` };
        }

        const foJson = await foRes.json();
        const fulfillmentOrders = foJson.fulfillment_orders || [];

        // Find all open or in-progress fulfillment orders
        const openFos = fulfillmentOrders.filter((fo: any) => fo.status === 'open' || fo.status === 'in_progress');

        const isUps = trackingNumber.toUpperCase().startsWith('1Z');
        const company = options?.company || (isUps ? 'UPS' : isStore2 ? 'DHL eCommerce' : undefined);
        const trackingUrl =
            options?.trackingUrl ||
            (trackingNumber
                ? isUps
                    ? `https://www.ups.com/track?tracknum=${trackingNumber}`
                    : isStore2
                        ? `https://kargotakip.dhl.com/?barkod=${trackingNumber}`
                        : undefined
                : undefined);
        const notifyCustomer = options?.notifyCustomer !== false;

        if (openFos.length === 0) {
            // If already fulfilled and we have a new/different tracking number, update tracking info
            const fulfillments = orderData.fulfillments || [];
            if (trackingNumber && fulfillments.length > 0) {
                const existingTracking = String(fulfillments[0].tracking_number || '').trim();
                if (existingTracking === trackingNumber) {
                    return { success: true, alreadyFulfilled: true, message: `Bu sipariş Shopify üzerinde zaten gönderildi (${trackingNumber}).` };
                }
                const fulfillmentId = fulfillments[0].id;
                const updateTrackingRes = await fetch(`https://${cleanDomain}/admin/api/2024-01/fulfillments/${fulfillmentId}/update_tracking.json`, {
                    method: 'POST',
                    headers: {
                        'X-Shopify-Access-Token': effectiveToken,
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        fulfillment: {
                            notify_customer: notifyCustomer,
                            tracking_info: {
                                number: trackingNumber,
                                ...(company ? { company } : {}),
                                ...(trackingUrl ? { url: trackingUrl } : {}),
                            },
                        },
                    }),
                });
                if (updateTrackingRes.ok) {
                    await db.orderActivity.create({
                        data: {
                            orderId: order.id,
                            author: 'Shopify Kargo Entegrasyonu',
                            action: 'CARGO_SUCCESS',
                            details: `Shopify'daki kargo takip bilgisi güncellendi: ${trackingNumber}${company ? ` (${company})` : ''}`,
                        },
                    });
                    return { success: true, message: `Shopify'daki kargo takip numarası güncellendi: ${trackingNumber}` };
                }
            }
            return { success: true, alreadyFulfilled: true, message: 'Bu sipariş Shopify üzerinde zaten gönderildi olarak işaretlenmiş.' };
        }

        // 3. Create fulfillment via Fulfillment Order(s)
        const fulfillmentBody: any = {
            message: 'Siparişiniz kargoya verildi.',
            notify_customer: notifyCustomer,
            line_items_by_fulfillment_order: openFos.map((fo: any) => ({
                fulfillment_order_id: fo.id,
            })),
        };
        if (trackingNumber) {
            fulfillmentBody.tracking_info = {
                number: trackingNumber,
                ...(company ? { company } : {}),
                ...(trackingUrl ? { url: trackingUrl } : {}),
            };
        }

        const createFulfillRes = await fetch(`https://${cleanDomain}/admin/api/2024-01/fulfillments.json`, {
            method: 'POST',
            headers: {
                'X-Shopify-Access-Token': effectiveToken,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ fulfillment: fulfillmentBody }),
        });

        if (!createFulfillRes.ok) {
            const errText = await createFulfillRes.text();
            console.error('[SHOPIFY_FULFILL_ERR] Failed to create fulfillment:', errText);
            await db.orderActivity.create({
                data: {
                    orderId: order.id,
                    author: 'Shopify Kargo Entegrasyonu',
                    action: 'CARGO_ERROR',
                    details: `Shopify Gönderim Hatası: ${errText.substring(0, 200)}`,
                },
            }).catch(() => {});
            return { error: `Shopify Gönderim Hatası: ${errText}` };
        }

        await db.orderActivity.create({
            data: {
                orderId: order.id,
                author: 'Shopify Kargo Entegrasyonu',
                action: 'CARGO_SUCCESS',
                details: trackingNumber
                    ? `Sipariş Shopify'da Gönderildi (Fulfilled) yapıldı. Takip No: ${trackingNumber}${company ? ` (${company})` : ''}`
                    : `Sipariş Shopify'da Gönderildi (Fulfilled) yapıldı.`,
            },
        });

        return {
            success: true,
            message: trackingNumber
                ? `Sipariş #${order.externalId} Shopify'da başarıyla Gönderildi olarak işaretlendi ve kargo takip numarası (${trackingNumber}) eklendi!`
                : `Sipariş #${order.externalId} Shopify'da başarıyla Gönderildi olarak işaretlendi!`,
        };
    } catch (err: any) {
        console.error('[SHOPIFY_FULFILL_EXCEPTION]', err);
        return { error: err.message };
    }
}

export interface ShopifyStructuredShippingInfo {
    contact_name: string;
    company_name?: string;
    contact_phone: string;
    contact_email: string;
    line_1: string;
    line_2?: string;
    city: string;
    state?: string;
    postal_code: string;
    country_alpha2: string;
    country_name?: string;
    currency: string;
    total_price: number;
    formattedAddress: string;
    formattedCity: string;
    items: Array<{
        title: string;
        sku: string;
        quantity: number;
        price: number;
    }>;
}

/**
 * Fetch exact structured shipping address & line item values for a Shopify order directly from Shopify Admin API.
 * Also repairs the order's address/city in DB if it was previously truncated/mangled.
 */
export async function fetchShopifyOrderShippingInfo(orderId: number): Promise<{
    success?: boolean;
    data?: ShopifyStructuredShippingInfo;
    error?: string;
}> {
    try {
        const order = await db.order.findUnique({
            where: { id: orderId },
            include: { items: true },
        });

        if (!order) {
            return { error: 'Sipariş bulunamadı.' };
        }

        const isStore2 = order.source === 'shopify_2';
        const isStore1 = order.source === 'shopify' || Boolean(order.barcode?.startsWith('SHOP-'));
        if (!isStore1 && !isStore2) {
            return { error: 'Bu sipariş bir Shopify siparişi değil.' };
        }

        const settings = await db.systemSetting.findMany({
            where: {
                key: {
                    in: [
                        'shopify_shop_domain',
                        'shopify_access_token',
                        'shopify_shop_domain_2',
                        'shopify_access_token_2',
                    ],
                },
            },
        });
        const sMap = settings.reduce((acc, curr) => ({ ...acc, [curr.key]: curr.value }), {} as Record<string, string>);
        const domain = isStore2 ? sMap['shopify_shop_domain_2'] : sMap['shopify_shop_domain'];
        const token = isStore2 ? sMap['shopify_access_token_2'] : sMap['shopify_access_token'];

        if (!domain || !token) {
            return { error: 'Shopify mağaza bağlantı bilgileri eksik.' };
        }

        const effectiveToken = await getShopifyAccessToken(domain, token);
        const cleanDomain = cleanShopifyDomain(domain);
        const externalId = order.externalId || order.barcode?.replace(/^SHOP2?-/, '') || '';

        let orderData: any = null;
        if (externalId) {
            try {
                const res = await fetch(`https://${cleanDomain}/admin/api/2024-01/orders/${externalId}.json`, {
                    headers: {
                        'X-Shopify-Access-Token': effectiveToken,
                        'Content-Type': 'application/json',
                    },
                    cache: 'no-store',
                });
                if (res.ok) {
                    const json = await res.json();
                    orderData = json.order;
                }
            } catch {}

            if (!orderData) {
                const searchName = encodeURIComponent(`#${externalId}`);
                const res = await fetch(`https://${cleanDomain}/admin/api/2024-01/orders.json?status=any&name=${searchName}`, {
                    headers: {
                        'X-Shopify-Access-Token': effectiveToken,
                        'Content-Type': 'application/json',
                    },
                    cache: 'no-store',
                });
                if (res.ok) {
                    const json = await res.json();
                    if (Array.isArray(json.orders) && json.orders.length > 0) {
                        orderData = json.orders[0];
                    }
                }
            }
        }

        if (!orderData) {
            return { error: `Shopify üzerinde #${externalId} siparişi bulunamadı.` };
        }

        const addr = orderData.shipping_address || orderData.billing_address || {};
        const customerObj = orderData.customer || {};
        const contactName =
            addr.name ||
            `${addr.first_name || ''} ${addr.last_name || ''}`.trim() ||
            `${customerObj.first_name || ''} ${customerObj.last_name || ''}`.trim() ||
            order.customer;

        const contactPhone = String(addr.phone || orderData.phone || customerObj.phone || order.phone || '').trim();
        const contactEmail = String(orderData.email || customerObj.email || order.email || '').trim();
        const companyName = addr.company ? String(addr.company).trim() : '';
        const line1 = String(addr.address1 || '').trim();
        const line2 = addr.address2 ? String(addr.address2).trim() : '';
        const cityName = String(addr.city || '').trim();
        const stateCode = String(addr.province_code || addr.province || '').trim();
        const stateFull = String(addr.province || addr.province_code || '').trim();
        const postalCode = String(addr.zip || '').trim();
        const countryAlpha2 = String(addr.country_code || '').trim().toUpperCase();
        const countryName = String(addr.country || countryAlpha2 || '').trim();

        const streetParts: string[] = [];
        if (companyName && companyName.toLowerCase() !== contactName.toLowerCase()) streetParts.push(companyName);
        if (line1) streetParts.push(line1);
        if (line2) streetParts.push(line2);
        const streetLine = streetParts.join(', ');

        const regionParts: string[] = [];
        if (cityName) regionParts.push(cityName);
        if (stateFull && stateFull.toLowerCase() !== cityName.toLowerCase()) regionParts.push(stateFull);
        if (postalCode) regionParts.push(postalCode);
        if (countryName) {
            regionParts.push(countryAlpha2 && countryName.toUpperCase() !== countryAlpha2 ? `${countryName} (${countryAlpha2})` : countryName);
        }
        const formattedCity = regionParts.join(', ');
        const formattedAddress = [streetLine, formattedCity].filter(Boolean).join('\n');

        // Auto-heal mangled/incomplete international address in DB without disturbing updatedAt
        if (isStore1 && formattedAddress && formattedCity) {
            const curCity = order.city || '';
            const curAddr = order.address || '';
            if (curCity.includes(' / ') || !curAddr.includes('\n') || (postalCode && !curCity.includes(postalCode))) {
                await db.order.update({
                    where: { id: order.id },
                    data: {
                        address: formattedAddress,
                        city: formattedCity,
                        updatedAt: order.updatedAt,
                    },
                }).catch(() => {});
            }
        }

        const currency = String(orderData.currency || 'USD').toUpperCase();
        const totalPrice = parseFloat(String(orderData.total_price || orderData.current_total_price || '0')) || 0;
        const rawItems = Array.isArray(orderData.line_items) ? orderData.line_items : [];
        const items = rawItems.map((it: any) => ({
            title: String(it.title || it.name || 'Wallpaper Mural').trim(),
            sku: String(it.sku || it.product_id || '').trim(),
            quantity: Number(it.quantity) || 1,
            price: parseFloat(String(it.price || '0')) || 0,
        }));

        return {
            success: true,
            data: {
                contact_name: contactName,
                company_name: companyName || undefined,
                contact_phone: contactPhone,
                contact_email: contactEmail,
                line_1: line1,
                line_2: line2 || undefined,
                city: cityName,
                state: stateCode || undefined,
                postal_code: postalCode,
                country_alpha2: countryAlpha2,
                country_name: countryName || undefined,
                currency,
                total_price: totalPrice,
                formattedAddress,
                formattedCity,
                items,
            },
        };
    } catch (err: any) {
        console.error('[SHOPIFY_FETCH_ADDR_ERR]', err);
        return { error: err.message };
    }
}

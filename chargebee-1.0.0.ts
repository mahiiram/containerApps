import {
  App,
  AppContext,
  ExecutionPayload,
  Field,
  FieldType,
  ControlType,
  WebhookSubscribeOutput,
  WebhookConfigurations,
  Trigger,
  Triggers,
} from "../src/dsl/konnectify-dsl";

function handleActionError(error: unknown, context: AppContext, operation: string): ExecutionPayload {
  context.logger?.error(`Operation '${operation}' failed:`, error);
  let statusCode = 500;
  let errorMessage = "An unknown error occurred.";
  let retryable = false;
  if (error instanceof Error) {
    errorMessage = error.message || errorMessage;
    if ((error as any).statusCode) {
      statusCode = (error as any).statusCode;
    } else if (errorMessage.includes("404") || errorMessage.includes("Not Found")) {
      statusCode = 404;
      errorMessage = "Resource not found.";
    } else if (errorMessage.includes("401") || errorMessage.includes("Unauthorized")) {
      statusCode = 401;
      errorMessage = "Authentication error. Please check your connection.";
    } else if (errorMessage.includes("403") || errorMessage.includes("Forbidden")) {
      statusCode = 403;
      errorMessage = "Permission denied. Please check your  scopes and permissions.";
    }
    retryable =
      errorMessage.includes("timeout") ||
      errorMessage.includes("rate limit") ||
      errorMessage.includes("502") ||
      errorMessage.includes("503") ||
      errorMessage.includes("504");
  }
  return {
    statusCode,
    data: {
      error: errorMessage,
      retryable,
    },
  };
}
function GenerateSchema(
  obj: Record<string, any>,
  requiredFields: string[] = [],
  options: Record<string, any> = {},
  labelFields: Record<string, string> = {},
  hintFields: Record<string, string> = {},
  multiSelectFields: string[] = [] // ⭐ NEW
): any[] {
  const result: Record<string, any> = {};

  function flattenObject(current: any, parentKey: string = "") {
    for (const key in current) {
      if (Object.prototype.hasOwnProperty.call(current, key)) {
        const newKey = parentKey ? `${parentKey}.${key}` : key;
        const value = current[key];

        if (Array.isArray(value)) {
          result[newKey] = value;
          value.forEach((item, index) => {
            const newIndexKey = `${newKey}.${index}`;
            if (typeof item === "object" && item !== null) {
              flattenObject(item, newIndexKey);
            } else {
              result[newIndexKey] = item;
            }
          });
        } else if (typeof value === "object" && value !== null) {
          flattenObject(value, newKey);
        } else {
          result[newKey] = value;
        }
      }
    }
  }

  flattenObject(obj);

  // -----------------------------
  // HELPERS
  // -----------------------------

  function mapType(value: any): string {
    if (typeof value === "boolean") return "boolean";
    if (typeof value === "number") return "number";
    if (Array.isArray(value)) return "array";
    if (typeof value === "string" && /\d{4}-\d{2}-\d{2}/.test(value)) {
      return "date_time";
    }
    return "string";
  }

  function getControlType(type: string): string {
    switch (type) {
      case "string":
        return "text";
      case "number":
        return "number";
      case "boolean":
        return "select";
      case "date_time":
        return "datetime";
      case "array":
        return "text-area";
      default:
        return "text";
    }
  }

  function prettifyLabel(key: string): string {
    return key
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[._-]/g, " ")
      .split(" ")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }

  function getLabel(key: string): string {
    return labelFields[key] || prettifyLabel(key);
  }

  function getHint(key: string, label: string): string {
    return hintFields?.[key] || `Enter ${label}`;
  }

  function isIndexedArrayPath(key: string): boolean {
    return /\.\d+\./.test(key) || /\.\d+$/.test(key);
  }

  function isMultiSelect(key: string): boolean {
    return multiSelectFields?.includes(key);
  }

  // -----------------------------
  // SHALLOW FIELD GENERATION
  // -----------------------------

  function generateFieldsShallow(obj: any): any[] {
    const fields: any[] = [];
    for (const key in obj) {
      if (obj.hasOwnProperty(key)) {
        fields.push(generateFieldShallow(key, obj[key]));
      }
    }
    return fields;
  }

  function generateFieldShallow(name: string, value: any): any {
    const type = mapType(value);
    const label = getLabel(name);

    const field: any = {
      name,
      label,
      optional: true,
      type,
      control_type: isMultiSelect(name) ? "multiselect" : getControlType(type),
      hint: getHint(name, label),
    };

    if (typeof value === "boolean") {
      field.pick_list = [
        { label: "True", value: "true" },
        { label: "False", value: "false" },
      ];
      field.control_type = "select";
    }

    if (Array.isArray(value)) {
      if (value.length > 0 && typeof value[0] === "object") field.of = "object";
      else if (value.length > 0 && typeof value[0] === "string") field.of = "string";
    }

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      field.type = "string";
      field.control_type = "text";
    }

    return field;
  }

  // -----------------------------
  // FINAL SCHEMA BUILD
  // -----------------------------

  return Object.keys(result)
    .filter((key) => {
      const value = result[key];
      if (Array.isArray(value) && /\.\d+\./.test(key)) return false;
      return true;
    })
    .map((key) => {
      const value = result[key];
      const type = mapType(value);
      const label = getLabel(key);

      const field: any = {
        name: key,
        label,
        type,
        control_type: isMultiSelect(key) ? "multiselect" : getControlType(type),
        optional: !requiredFields.includes(key),
        hint: getHint(key, label),
      };

      // Boolean picklist
      if (type === "boolean") {
        field.pick_list = [
          { label: "True", value: "true" },
          { label: "False", value: "false" },
        ];
        field.control_type = "select";
      }

      // Custom picklists
      if (options[key]) {
        field.pick_list = options[key];
        field.control_type = isMultiSelect(key) ? "multiselect" : "select";
      }

      // Arrays of objects
      if (type === "array" && Array.isArray(value) && value.length > 0 && typeof value[0] === "object") {
        field.of = "object";
        field.label = `${label} (Iteration)`;

        if (!isIndexedArrayPath(key)) {
          field.propChildren = generateFieldsShallow(value[0]);
        }
      }

      // Arrays of strings
      if (type === "array" && Array.isArray(value) && value.length > 0 && typeof value[0] === "string") {
        field.of = "string";
        field.label = `${label} (Iteration)`;
      }

      return field;
    });
}

function removeEmpty(obj: any): any {
  Object.keys(obj).forEach((key) => {
    if (typeof obj[key] === "object" && obj[key] !== null) {
      if (Array.isArray(obj[key])) {
        if (obj[key].length === 0) delete obj[key];
        else {
          obj[key] = obj[key].filter((item: any) => {
            if (typeof item === "object" && item !== null) {
              removeEmpty(item);
              return Object.keys(item).length > 0;
            } else return item !== "";
          });
          if (obj[key].length === 0) delete obj[key];
        }
      } else {
        removeEmpty(obj[key]);
        if (Object.keys(obj[key]).length === 0) delete obj[key];
      }
    } else if (obj[key] === "" || obj[key] === null || obj[key] === undefined) delete obj[key];
  });
  return obj;
}
function deepMergeAll(objects: any[]): any {
  function isPlainObject(value: any) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  // Merge all objects in an array to get a single object with all keys
  function mergeArrayObjects(arr: any[]): any[] {
    if (arr.length === 0) return [];

    // Check if array contains objects
    const objectItems = arr.filter(isPlainObject);
    if (objectItems.length === 0) return arr.slice(0, 1);

    // Merge all objects to get complete key set, then return as single-item array
    const mergedObject = objectItems.reduce((acc, obj) => {
      return deepMerge(acc, obj);
    }, {});

    return [mergedObject];
  }

  function deepMerge(obj1: any, obj2: any): any {
    if (Array.isArray(obj1) && Array.isArray(obj2)) {
      // Combine arrays first, then merge all objects within
      const combined = [...obj1, ...obj2];
      return mergeArrayObjects(combined);
    }
    if (isPlainObject(obj1) && isPlainObject(obj2)) {
      const result = { ...obj1 };
      for (const key of Object.keys(obj2)) {
        if (key in result) {
          result[key] = deepMerge(result[key], obj2[key]);
        } else {
          result[key] = obj2[key];
        }
      }
      return result;
    }
    // For primitive values, prefer non-null/undefined
    return obj1 !== undefined && obj1 !== null ? obj1 : obj2;
  }

  return objects.filter((o) => o && typeof o === "object").reduce((acc, obj) => deepMerge(acc, obj), {});
}
function flattenAndReplace(obj: any, parentKey = "", result: any = {}) {
  for (const key in obj) {
    const value = obj[key];
    const separator = Array.isArray(value) ? "::" : ":";
    const newKey = parentKey ? `${parentKey}${separator}${key}` : key;

    if (Array.isArray(value)) {
      // Flatten array of objects
      if (value.length && typeof value[0] === "object") {
        value.forEach((item, index) => {
          flattenAndReplace(item, `${newKey}::${index}`, result);
        });
      } else {
        result[newKey] = value;
      }
    } else if (typeof value === "object" && value !== null) {
      flattenAndReplace(value, newKey, result);
    } else {
      result[newKey] = value;
    }
  }
  return result;
}
function unflattenObject(flatObj: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};

  for (const flatKey in flatObj) {
    const value = flatObj[flatKey];
    const parts = flatKey.split(/(::|:)/g).filter(Boolean);
    let current = result;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];

      if (part === ":") continue;
      if (part === "::") continue;

      // Array case ::index
      if (parts[i + 1] === "::") {
        const arrayKey = part;
        const index = Number(parts[i + 2]);

        if (!Array.isArray(current[arrayKey])) current[arrayKey] = [];

        if (!current[arrayKey][index] || typeof current[arrayKey][index] !== "object") {
          current[arrayKey][index] = {};
        }

        current = current[arrayKey][index];
        i += 2;
      } else if (i === parts.length - 1) {
        current[part] = value;
      } else {
        if (!current[part] || typeof current[part] !== "object") {
          current[part] = {};
        }
        current = current[part];
      }
    }
  }

  // --- CLEAN UNDEFINED ARRAY SLOTS ---
  function clean(obj: any): any {
    if (Array.isArray(obj)) {
      return obj.filter((x) => x !== undefined).map(clean);
    }
    if (obj && typeof obj === "object") {
      for (const key of Object.keys(obj)) {
        obj[key] = clean(obj[key]);
      }
    }
    return obj;
  }

  return clean(result);
}
function encodeFormBody(
  data: any,
  config: {
    arrayObjectFields?: string[];
    objectFields?: string[];
  } = {}
): string {
  const { arrayObjectFields = [], objectFields = [] } = config;
  const encoded: string[] = [];

  for (const key in data) {
    const value = data[key];

    // 🔹 Array of objects
    if (arrayObjectFields.includes(key) && Array.isArray(value)) {
      value.forEach((item: any, index: number) => {
        if (!item || typeof item !== "object") return;

        for (const field in item) {
          const fieldValue = item[field];
          if (fieldValue !== undefined && fieldValue !== null && fieldValue !== "") {
            encoded.push(`${key}[${field}][${index}]=${encodeURIComponent(fieldValue)}`);
          }
        }
      });

      // 🔹 Nested object
    } else if (objectFields.includes(key) && typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const subKey in value) {
        const subValue = value[subKey];
        if (subValue !== undefined && subValue !== null && subValue !== "") {
          encoded.push(`${key}[${subKey}]=${encodeURIComponent(subValue)}`);
        }
      }

      // 🔹 Simple array
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (item !== undefined && item !== null && item !== "") {
          encoded.push(`${key}[${index}]=${encodeURIComponent(item)}`);
        }
      });

      // 🔹 Primitive
    } else {
      if (value !== undefined && value !== null && value !== "") {
        encoded.push(`${key}=${encodeURIComponent(value)}`);
      }
    }
  }

  return encoded.join("&");
}
async function makeChargebeeRequest(
  context: AppContext,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: any,
  encodeConfig?: {
    arrayObjectFields?: string[];
    objectFields?: string[];
  }
): Promise<ExecutionPayload> {
  const { apiKey, base_url }: any = context.auth;

  if (!apiKey || !base_url) {
    return {
      statusCode: 401,
      data: { error: "Missing Chargebee authentication details." },
    };
  }

  let url = `${base_url.replace(/\/+$/, "")}/api/v2/${path.replace(/^\/+/, "")}`;

  const headers: Record<string, string> = {
    Authorization: "Basic " + context.btoa(`${apiKey}:`),
  };

  let requestBody: string | undefined = undefined;

  // 🔹 Handle GET (query params)
  if (method === "GET" && body && Object.keys(body).length > 0) {
    const queryString = encodeFormBody(body, encodeConfig || {});
    url += `?${queryString}`;
  }

  // 🔹 Handle POST / PUT
  if ((method === "POST" || method === "PUT") && body) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    requestBody = encodeFormBody(body, encodeConfig || {});
  }

  try {
    const response = await context.fetch(url, {
      method,
      headers,
      body: requestBody, // undefined for GET/DELETE
    });

    const responseText = await response.text();

    let parsed: any = {};
    try {
      parsed = responseText ? JSON.parse(responseText) : {};
    } catch {
      parsed = responseText;
    }
    if (!response.ok) {
      return {
        statusCode: response.status,
        data: { error: parsed },
      };
    }

    return {
      statusCode: response.status,
      data: parsed,
    };
  } catch (err: any) {
    context.logger?.error("Chargebee API Error:", err);

    return {
      statusCode: 500,
      data: { error: err?.message || "Unexpected API error" },
    };
  }
}
function normalizeCouponIds(value: any): string[] | undefined {
  if (!value) return undefined;

  // If already array
  if (Array.isArray(value)) {
    const cleaned = value.map((v) => (typeof v === "string" ? v.trim() : "")).filter((v) => v.length > 0);

    return cleaned.length > 0 ? cleaned : undefined;
  }

  // If stringified JSON array
  if (typeof value === "string" && value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        const cleaned = parsed
          .map((v: any) => (typeof v === "string" ? v.trim() : ""))
          .filter((v: string) => v.length > 0);

        return cleaned.length > 0 ? cleaned : undefined;
      }
    } catch {
      return undefined;
    }
  }

  // If comma separated string: ",,,c1,,c2"
  if (typeof value === "string") {
    const cleaned = value
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);

    return cleaned.length > 0 ? cleaned : undefined;
  }

  return undefined;
}
//Quote
const createQuoteObject = () => ({
  id: "8",
  name: "Encryption Charge Quote",
  po_number: "PO-12345",
  status: "open",
  operation_type: "create_subscription_for_customer",
  price_type: "tax_exclusive",
  valid_till: 1581272999,
  date: 1580375736,
  total_payable: 1800,
  charge_on_acceptance: 1800,
  updated_at: 1580375736,
  resource_version: 1580375736112,
  object: "quote",
  currency_code: "USD",
  customer_id: "__test__8aszcSOcl7qp2S",
  subscription_id: "sub_test_123",
  invoice_id: "inv_test_123",

  vat_number: "GB123456789",
  vat_number_prefix: "GB",
  tax_category: "standard",

  contract_term_start: 1517494517,
  contract_term_end: 1549030517,
  contract_term_termination_fee: 500,

  sub_total: 4500,
  total: 4500,
  total_contract_value: 4500,
  total_discount: 0,

  credits_applied: 0,
  amount_paid: 0,
  amount_due: 4500,

  version: 1,

  notes: ["Special pricing for enterprise customer"],

  business_entity_id: "be_default",

  deleted: false,

  billing_address: {
    first_name: "John",
    last_name: "Doe",
    email: "john@example.com",
    company: "Acme Inc",
    phone: "+1-555-1234",
    line1: "123 Main St",
    city: "New York",
    state: "NY",
    country: "US",
    zip: "10001",
    validation_status: "not_validated",
  },

  shipping_address: {
    first_name: "John",
    last_name: "Doe",
    line1: "123 Main St",
    city: "New York",
    state: "NY",
    country: "US",
    zip: "10001",
    validation_status: "not_validated",
  },

  line_items: [
    {
      id: "__test__8aszcSOcl7z92d",
      subscription_id: "sub_test_123",
      customer_id: "__test__8aszcSOcl7qp2S",

      date_from: 1517494517,
      date_to: 1517494517,

      description: "Encryption Charge USD Monthly",
      entity_description: "Monthly encryption add-on",

      entity_id: "encryption-charge-USD",
      entity_type: "charge_item_price",

      pricing_model: "flat_fee",

      quantity: 1,
      unit_amount: 4000,
      amount: 4000,

      discount_amount: 0,
      item_level_discount_amount: 0,

      tax_amount: 0,
      tax_rate: 0,

      is_taxed: false,
      metered: false,

      object: "line_item",
    },
  ],

  line_item_discounts: [
    {
      line_item_id: "__test__8aszcSOcl7z92d",
      discount_type: "item_level_discount",
      entity_id: "discount_10",
      discount_amount: 500,
    },
  ],

  line_item_taxes: [
    {
      line_item_id: "__test__8aszcSOcl7z92d",
      tax_name: "GST",
      tax_rate: 10,
      taxable_amount: 4000,
      tax_amount: 400,
    },
  ],

  taxes: [
    {
      name: "GST",
      amount: 400,
    },
  ],

  discounts: [
    {
      amount: 500,
      entity_type: "document_level_discount",
      discount_type: "fixed_amount",
      entity_id: "discount_10",
    },
  ],
});
function QuoteSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      quote: createQuoteObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function QuoteOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          quote: createQuoteObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createQuoteTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: QuoteSample(eventType),

    output_schema: QuoteOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Helper Funciton

async function getAllCoupons(context: AppContext): Promise<any[]> {
  try {
    let allCoupons: any[] = [];
    let nextOffset: string | null = null;

    do {
      const endpoint = nextOffset ? `coupons?limit=100&offset=${nextOffset}` : `coupons?limit=100`;

      const result: any = await makeChargebeeRequest(context, "GET", endpoint);
      if (result.data?.error) {
        return result;
      }

      const coupons = result?.data?.list || [];

      const mapped = coupons.map((entry: any) => {
        const coupon = entry?.coupon;

        return {
          label: coupon?.name ?? coupon?.id ?? "Unnamed Coupon",
          value: coupon?.id,
        };
      });

      allCoupons.push(...mapped);

      nextOffset = result?.data?.next_offset ?? null;
    } while (nextOffset);

    return allCoupons;
  } catch (error) {
    console.error("❌ Error fetching Chargebee coupons:", error);
    return [];
  }
}
async function getAllItemFamilies(context: AppContext): Promise<any[]> {
  try {
    let allFamilies: any[] = [];
    let nextOffset: string | null = null;

    do {
      const endpoint = nextOffset ? `item_families?limit=100&offset=${nextOffset}` : `item_families?limit=100`;

      const result: any = await makeChargebeeRequest(context, "GET", endpoint);
      if (result.data?.error) {
        return result;
      }

      const families = result?.data?.list || [];

      const mapped = families.map((entry: any) => ({
        label: entry?.item_family?.name ?? "Unnamed Family",
        value: entry?.item_family?.id,
      }));

      allFamilies.push(...mapped);

      nextOffset = result?.data?.next_offset ?? null;
    } while (nextOffset);

    return allFamilies;
  } catch (error) {
    console.error("❌ Error fetching Chargebee item families:", error);
    return [];
  }
}
async function getAllItemPrices(context: AppContext): Promise<any[]> {
  try {
    let allPrices: any[] = [];
    let nextOffset: string | null = null;

    do {
      const endpoint = nextOffset ? `item_prices?limit=100&offset=${nextOffset}` : `item_prices?limit=100`;

      const result: any = await makeChargebeeRequest(context, "GET", endpoint);
      if (result.data?.error) {
        return result;
      }

      const prices = result?.data?.list || [];

      const mapped = prices.map((entry: any) => {
        const price = entry?.item_price;

        return {
          label: price?.name ?? "Unnamed Price",
          value: price?.id,
        };
      });

      allPrices.push(...mapped);

      nextOffset = result?.data?.next_offset ?? null;
    } while (nextOffset);

    return allPrices;
  } catch (error) {
    console.error("❌ Error fetching Chargebee item prices:", error);
    return [];
  }
}
async function getAllPaymentSources(context: AppContext): Promise<any[]> {
  try {
    let allSources: any[] = [];
    let nextOffset: string | null = null;

    do {
      const endpoint = nextOffset ? `payment_sources?limit=100&offset=${nextOffset}` : `payment_sources?limit=100`;

      const result: any = await makeChargebeeRequest(context, "GET", endpoint);
      if (result.data?.error) {
        return result;
      }

      const sources = result?.data?.list || [];

      const mapped = sources.map((entry: any) => {
        const source = entry?.payment_source;

        const brand = source?.card?.brand ?? "";
        const last4 = source?.card?.last4 ?? "";
        const expiry = source?.card ? `${source.card.expiry_month}/${source.card.expiry_year}` : "";

        return {
          label: `${brand.toUpperCase()} ****${last4} (${expiry}) - ${source?.customer_id}`,
          value: source?.id,
        };
      });

      allSources.push(...mapped);

      nextOffset = result?.data?.next_offset ?? null;
    } while (nextOffset);

    return allSources;
  } catch (error) {
    console.error("❌ Error fetching Chargebee payment sources:", error);
    return [];
  }
}
async function validateConnection(context: AppContext): Promise<{ success: boolean; error?: string }> {
  try {
    const resp: any = await makeChargebeeRequest(context, "GET", "customers");
    if (resp.data?.error) {
      return resp;
    }

    if (resp.statusCode >= 200 && resp.statusCode < 300) {
      return { success: true };
    }
    return {
      success: false,
      error: resp?.data?.error || "OAuth validation failed",
    };
  } catch (err: any) {
    return { success: false, error: err?.message || "Unexpected error" };
  }
}

///Trigger Functions
//Webhook Base Functions
function createChargebeeWebhookBase(eventName: string) {
  return {
    batch: false,
    bulk: false,
    deprecated: false,
    cursor_enabled: false,
    has_config_fields: true,
    display_priority: 1,
    type: "webhook",

    dedup: (record: any) => record?.id || record?.content?.coupon?.id || String(Date.now()),

    hook_type: "per_connection",

    webhook_key: (context: AppContext) => `cb_${eventName}_${context?.auth?.site || "default"}`,

    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: '{"Content-Type":"application/json"}',
    webhook_response_status: 200,
    webhook_payload_type: "json",
  };
}
async function cbSubscribe(context: AppContext, eventName: string) {
  const webhookUrl = (context.payload?.data as any)?.webhookEndpoint;
  const name = context.payload?.config_fields?.name;

  if (!webhookUrl || typeof webhookUrl !== "string") {
    throw new Error("Invalid webhook URL.");
  }

  const result: any = await makeChargebeeRequest(context, "POST", "/webhook_endpoints", {
    name,
    url: webhookUrl,
    enabled_events: [eventName],
  });

  if (result.data?.error) return result;

  const endpoint = result?.data?.webhook_endpoint;

  if (!endpoint?.id) {
    throw new Error("Failed to create Chargebee webhook endpoint.");
  }

  return {
    webhook_id: endpoint.id,
    webhook_url: webhookUrl,
  };
}
async function cbAddEvent(context: AppContext, eventName: string) {
  const { webhook_id: webhookId }: any = context?.payload?.data?.webhookSubscribeOutput;

  if (!webhookId) throw new Error("Invalid webhook ID.");

  const getRes = await makeChargebeeRequest(context, "GET", `/webhook_endpoints/${webhookId}`);

  if (getRes.data?.error) return getRes;

  const endpoint: any = getRes?.data?.webhook_endpoint;

  const updatedEvents = Array.from(new Set([...(endpoint.enabled_events || []), eventName]));

  const result = await makeChargebeeRequest(context, "POST", `/webhook_endpoints/${webhookId}`, {
    enabled_events: updatedEvents,
  });

  if (result.data?.error) return result;

  return { webhook_id: webhookId };
}
async function cbRemoveEvent(context: AppContext, eventName: string) {
  const { webhook_id: webhookId }: any = context?.payload?.data?.webhookSubscribeOutput;

  if (!webhookId) throw new Error("Invalid webhook ID.");

  const getRes = await makeChargebeeRequest(context, "GET", `/webhook_endpoints/${webhookId}`);

  if (getRes.data?.error) return getRes;

  const endpoint: any = getRes?.data?.webhook_endpoint;

  const updatedEvents: any = (endpoint.enabled_events || []).filter((e: string) => e !== eventName);

  if (updatedEvents.length === 0) {
    return makeChargebeeRequest(context, "DELETE", `/webhook_endpoints/${webhookId}`);
  }

  return makeChargebeeRequest(context, "POST", `/webhook_endpoints/${webhookId}`, { enabled_events: updatedEvents });
}
async function cbUnsubscribe(context: AppContext) {
  const { webhook_id: id }: any = context?.payload?.data?.webhookSubscribeOutput;

  if (!id) throw new Error("Invalid webhook ID.");

  return makeChargebeeRequest(context, "POST", `/webhook_endpoints/${id}/delete`);
}
async function cbRefresh(context: AppContext, eventName: string) {
  const webhookUrl = (context.payload?.data as any)?.webhookEndpoint;
  const name = context.payload.config_fields.name;

  const res: any = await makeChargebeeRequest(context, "POST", "/webhook_endpoints", {
    name: name,
    url: webhookUrl,
    enabled_events: [eventName],
  });
  if (res.data?.error) {
    return res;
  }

  const endpoint = res?.data?.webhook_endpoint;

  return [
    {
      webhook_id: endpoint.id,
      webhook_url: webhookUrl,
    },
    endpoint.id,
  ];
}
function cbNotification(_context: AppContext, _input: any[], payload: any) {
  return payload;
}
function cbConfigFields() {
  return {
    fields: async (): Promise<any> => [
      {
        name: "name",
        label: "Webhook Name",
        type: "string",
        optional: false,
      },
    ],
  };
}

//Gift
function createGiftObject() {
  return {
    auto_claim: false,

    claim_expiry_date: 1525850488,

    gift_receiver: {
      customer_id: "receiver",
      email: "james@user.com",
      first_name: "James",
      last_name: "William",
      object: "gift_receiver",
      subscription_id: "__test__8asuuSB15GTGh",
    },

    gift_timelines: [
      {
        object: "gift_timeline",
        occurred_at: 1517469689,
        status: "scheduled",
      },
    ],

    gifter: {
      customer_id: "gifter",
      invoice_id: "__demo_inv__1",
      object: "gifter",
      signature: "Sam",
    },

    id: "__test__gift_id",

    no_expiry: false,

    object: "gift",

    resource_version: 1517469689000,

    scheduled_at: 1518074488,

    status: "scheduled",

    updated_at: 1517469689,
  };
}
function GiftSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      gift: createGiftObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function GiftOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          gift: createGiftObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createGiftTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: GiftSample(eventName),

    output_schema: GiftOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
//Differential Price
const createDifferentialPriceObject = () => ({
  id: "9d6e5ac7-5c3a-4b63-a148-c182d51ed122",
  item_price_id: "sample-addon-weekly-usd",
  parent_item_id: "basic",

  price: 100,
  price_in_decimal: "1.00",

  status: "active",
  currency_code: "USD",

  created_at: 1594110588,
  modified_at: 1594110588,
  updated_at: 1594110588,

  resource_version: 1594110588325,

  business_entity_id: "be_default",
  deleted: false,

  tiers: [
    {
      starting_unit: 1,
      ending_unit: 100,
      price: 100,
      pricing_type: "per_unit",
    },
    {
      starting_unit: 101,
      ending_unit: 500,
      price: 80,
      pricing_type: "per_unit",
    },
    {
      starting_unit: 501,
      price: 60,
      pricing_type: "package",
      package_size: 100,
    },
  ],

  parent_periods: [
    {
      period_unit: "month",
      period: 1,
    },
  ],

  object: "differential_price",
});
function DifferentialPriceSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      differential_price: createDifferentialPriceObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function DifferentialPriceOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          differential_price: createDifferentialPriceObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createDifferentialPriceTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: DifferentialPriceSample(eventType),

    output_schema: DifferentialPriceOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
// Item
function ItemSample(eventType: string) {
  return async (context: AppContext) => {
    const res: any = await makeChargebeeRequest(context, "GET", "items");
    if (res.data?.error) {
      return res;
    }

    if (!res?.data?.list) {
      throw new Error("No sample data found for endpoint: items");
    }

    const merged = deepMergeAll(res.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        item: { ...merged.item },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function ItemOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const res: any = await makeChargebeeRequest(context, "GET", "items");
      if (res.data?.error) {
        return res;
      }

      if (!res?.data?.list) {
        throw new Error("No sample data found for endpoint: items");
      }

      const merged = deepMergeAll(res.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          item: { ...merged.item },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createItemTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: ItemSample(eventType),

    output_schema: ItemOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Item Family Functions
const createItemFamilyObject = () => ({
  id: "acme-inc",

  name: "Acme Inc Family",
  description: "Acme Inc Family",

  status: "active",

  resource_version: 1576400459324,
  updated_at: 1576400459,

  channel: "web",
  business_entity_id: "be_default",

  deleted: false,

  object: "item_family",
});
function ItemFamilySample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      item_family: createItemFamilyObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function ItemFamilyOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          item_family: createItemFamilyObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createItemFamilyTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: ItemFamilySample(eventType),

    output_schema: ItemFamilyOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//OmnichannelSubscription

function createOmnichannelSubscriptionObject() {
  return {
    id: "__test__os_AHsdfs123ld1",
    app_id: "__test__gps_sdfwerzx5134",
    customer_id: "__test__XpbTXGTSRp3gEsD8",
    id_at_source: "20000006743",
    source: "google_play_store",
    created_at: 1517487053,
    resource_version: 1737000000000,
    object: "omnichannel_subscription",

    omnichannel_subscription_items: [
      {
        id: "__test__osi_BXswds133lf1",
        item_id_at_source: "com.example.landmarks.premium",
        item_parent_id_at_source: "com.example.landmarks",
        status: "active",
        auto_renew_status: "on",
        current_term_start: 1728988425,
        current_term_end: 1731666825,
        has_scheduled_changes: false,
        resource_version: 1737000000000,

        omnichannel_subscription_item_offers: [
          {
            id: "__test__off__AHsdfs123LD1",
            offer_id_at_source: "intro_offer_google_monthly",
            category: "introductory",
            type: "free_trial",
            discount_type: "percentage",
            duration: "P1M",
            percentage: 50,
            price_currency: "USD",
            price_units: 2,
            price_nanos: 90000000,
            offer_term_start: 1752676649,
            offer_term_end: 1755268649,
            resource_version: 1737000000000,
          },
        ],
      },
    ],

    initial_purchase_transaction: {
      id: "__test__txn_INIT123",
      id_at_source: "GPA.1234-5678-9012-34567",
      price_currency: "USD",
      price_units: 9,
      price_nanos: 990000000,
      type: "purchase",
      transacted_at: 1728988425,
      created_at: 1728988425,
      resource_version: 1737000000000,
    },
  };
}
function createOmnichannelSubscriptionTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: OmnichannelSubscriptionWithCustomerSample(eventType),

    output_schema: OmnichannelSubscriptionWithCustomerOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Omnichannel Subscription With Customer
function OmnichannelSubscriptionWithCustomerSample(eventType: string) {
  return async (context: AppContext) => {
    const custRes: any = await makeChargebeeRequest(context, "GET", "customers");
    if (custRes.data?.error) {
      return custRes;
    }

    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const custData = deepMergeAll(custRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",
      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        omnichannel_subscription: createOmnichannelSubscriptionObject(),
        customer: { ...custData.customer },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function OmnichannelSubscriptionWithCustomerOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const custRes: any = await makeChargebeeRequest(context, "GET", "customers");
      if (custRes.data?.error) {
        return custRes;
      }

      if (!custRes?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const custData = deepMergeAll(custRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          omnichannel_subscription: createOmnichannelSubscriptionObject(),
          customer: { ...custData.customer },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
//Order Functions
function createOrderObject() {
  return {
    id: "__test__KyVnHhSBWlm1j2m7",
    document_number: "ORD-10021",
    invoice_id: "__demo_inv__2",
    subscription_id: "__test__sub_12345",
    customer_id: "__test__cust_67890",

    status: "new",
    cancellation_reason: "product_not_required",
    payment_status: "not_paid",
    order_type: "manual",
    price_type: "tax_exclusive",

    reference_id: "EXT-ORDER-9981",
    fulfillment_status: "Awaiting Shipment",
    order_date: 1517678686,
    shipping_date: 1517765086,
    note: "Handle with care",
    tracking_id: "TRK123456789",
    tracking_url: "https://carrier.example.com/TRK123456789",
    batch_id: "BATCH-01",
    created_by: "full_access_key_v1",
    shipment_carrier: "DHL",

    invoice_round_off_amount: 0,
    tax: 150,
    amount_paid: 0,
    amount_adjusted: 0,
    refundable_credits_issued: 0,
    refundable_credits: 0,
    rounding_adjustement: 0,

    paid_on: 1517679000,
    shipping_cut_off_date: 1517682286,

    created_at: 1517678686,
    status_update_at: 1517678686,
    delivered_at: 1517851486,
    shipped_at: 1517765086,

    resource_version: 1517678686000,
    updated_at: 1517678686,
    cancelled_at: 0,

    resent_status: "fully_resent",
    is_resent: false,
    original_order_id: "__test__orig_order_1",

    discount: 100,
    sub_total: 1000,
    total: 1050,

    deleted: false,
    currency_code: "USD",

    is_gifted: false,
    gift_note: "",
    gift_id: "",

    resend_reason: "customer_request",
    business_entity_id: "__test__be_001",

    order_line_items: [
      {
        id: "__test__oli_1",
        invoice_id: "__demo_inv__2",
        invoice_line_item_id: "__demo_ili_1",
        unit_price: 1000,
        description: "Premium Plan - Monthly",
        amount: 1000,
        fulfillment_quantity: 1,
        fulfillment_amount: 1050,
        tax_amount: 150,
        amount_paid: 0,
        amount_adjusted: 0,
        refundable_credits_issued: 0,
        refundable_credits: 0,
        is_shippable: true,
        sku: "PREM-MONTH",
        status: "queued",
        entity_type: "plan_item_price",
        entity_id: "premium_monthly",
        item_level_discount_amount: 50,
        discount_amount: 100,
      },
    ],

    shipping_address: {
      first_name: "John",
      last_name: "Doe",
      email: "john@example.com",
      company: "Acme Inc",
      phone: "+14155550123",
      line1: "123 Market St",
      line2: "Suite 400",
      line3: "",
      city: "San Francisco",
      state_code: "CA",
      state: "California",
      country: "US",
      zip: "94105",
      validation_status: "valid",
    },

    billing_address: {
      first_name: "John",
      last_name: "Doe",
      email: "john@example.com",
      company: "Acme Inc",
      phone: "+14155550123",
      line1: "123 Market St",
      line2: "Suite 400",
      line3: "",
      city: "San Francisco",
      state_code: "CA",
      state: "California",
      country: "US",
      zip: "94105",
      validation_status: "valid",
    },

    line_item_taxes: [
      {
        line_item_id: "__test__oli_1",
        tax_name: "Sales Tax",
        tax_rate: 15,
        date_from: 1517678686,
        date_to: 1517765086,
        prorated_taxable_amount: 1000,
        is_partial_tax_applied: false,
        is_non_compliance_tax: false,
        taxable_amount: 1000,
        tax_amount: 150,
        tax_juris_type: "state",
        tax_juris_name: "California",
        tax_juris_code: "CA",
        tax_amount_in_local_currency: 150,
        local_currency_code: "USD",
      },
    ],

    line_item_discounts: [
      {
        line_item_id: "__test__oli_1",
        discount_type: "item_level_coupon",
        entity_id: "WELCOME10",
        discount_amount: 100,
      },
    ],

    linked_credit_notes: [
      {
        id: "__test__cn_1",
        type: "adjustment",
        status: "adjusted",
        amount: 50,
        amount_adjusted: 50,
        amount_refunded: 0,
      },
    ],

    resent_orders: [
      {
        order_id: "__test__resend_1",
        reason: "Damaged shipment",
        amount: 1050,
      },
    ],

    object: "order",
  };
}
function OrderSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      order: createOrderObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function OrderOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          order: createOrderObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createOrderTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: OrderSample(eventType),

    output_schema: OrderOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//

async function createSubscriptionWithCustomerInvoiceTrigger(eventName: string, meta: any) {
  return {
    id: eventName,
    ...meta,

    config_fields: cbConfigFields(),

    sample: SubscriptionWithCustomerInvoiceSample(eventName),

    output_schema: SubscriptionWithCustomerInvoiceOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
function createSubscriptionWithCustomerTrigger(eventName: string, meta: any) {
  return {
    id: eventName,
    ...meta,

    config_fields: cbConfigFields(),

    sample: SubscriptionWithCustomerSample(eventName),

    output_schema: SubscriptionWithCustomerOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}

//Coupons
async function createCouponTrigger(eventName: string, meta: any) {
  return {
    id: eventName,
    ...meta,

    config_fields: cbConfigFields(),
    sample: CouponSample(eventName),
    output_schema: CouponOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
function CouponSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      coupon: {
        id: "cbdemo_coupon",
        name: "Demo Coupon",
        invoice_name: "Demo Discount",
        discount_type: "percentage",
        discount_percentage: 20,
        duration_type: "one_time",
        status: "active",
        deleted: true,
        created_at: 1770873059,
        updated_at: 1770873059,
        object: "coupon",
      },
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function CouponOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const result: any = await makeChargebeeRequest(context, "GET", "coupons");
      if (result.data?.error) {
        return result;
      }
      if (!result?.data?.list) {
        throw new Error("No sample data found for endpoint: coupons");
      }

      const data = deepMergeAll(result.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          coupon: {
            ...data.coupon,
            deleted: false,
          },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
//Customer
async function createCustomerTrigger(eventName: string, meta: any) {
  return {
    id: eventName,
    ...meta,

    config_fields: cbConfigFields(),

    sample: CustomerSample(eventName),

    output_schema: CustomerOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
function CustomerSample(eventType: string) {
  return async (context: AppContext) => {
    const result: any = await makeChargebeeRequest(context, "GET", "customers");
    if (result.data?.error) {
      return result;
    }
    if (!result?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const data = deepMergeAll(result.data.list);
    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        customer: {
          ...data.customer,
        },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function CustomerOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const result: any = await makeChargebeeRequest(context, "GET", "customers");
      if (result.data?.error) {
        return result;
      }
      if (!result?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const data = deepMergeAll(result.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          customer: {
            ...data.customer,
          },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };
      return GenerateSchema(sample);
    },
  };
}
// Invoice
function InvoiceSample(eventType: string) {
  return async (context: AppContext) => {
    const result: any = await makeChargebeeRequest(context, "GET", "invoices");
    if (result.data?.error) {
      return result;
    }
    if (!result?.data?.list) {
      throw new Error("No sample data found for endpoint: invoices");
    }

    const data = deepMergeAll(result.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        invoice: {
          ...data.invoice,
        },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function InvoiceOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const result: any = await makeChargebeeRequest(context, "GET", "invoices");
      if (result.data?.error) {
        return result;
      }
      if (!result?.data?.list) {
        throw new Error("No sample data found for endpoint: invoices");
      }

      const data = deepMergeAll(result.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          invoice: {
            ...data.invoice,
          },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createInvoiceOnlyTrigger(eventName: string, meta: any) {
  return {
    id: eventName,
    ...meta,

    config_fields: cbConfigFields(),

    sample: InvoiceSample(eventName),

    output_schema: InvoiceOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
//Attached Item
function createAttachedItemObject() {
  return {
    created_at: 1594107090,
    id: "85943f11-6014-4ab5-990d-60c86a9c2893",

    item_id: "day-pass",
    parent_item_id: "cb-demo",

    quantity: 1,
    quantity_in_decimal: "",

    billing_cycles: "",
    charge_on_event: "",
    charge_once: "",

    channel: "",
    business_entity_id: "",

    deleted: "",

    resource_version: 1594107092592,
    status: "active",
    type: "recommended",

    updated_at: 1594107092,

    object: "attached_item",
  };
}
function AttachedItemSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      attached_item: createAttachedItemObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function AttachedItemOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          attached_item: createAttachedItemObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createAttachedItemTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: AttachedItemSample(eventName),

    output_schema: AttachedItemOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
// Impacted Item

const createImpactedItemObject = () => ({
  count: 1,

  items: [
    {
      id: "base_plan",
      type: "PLAN",
    },
  ],

  download: {
    download_url: "https://example.com/download.json",
    valid_till: 1655969883,
    object: "download",
  },

  object: "impacted_item",
});
//Feature Event
function FeatureEventSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      feature: createFeatureObject(),
      impacted_item: createImpactedItemObject(),
      impacted_subscription: createImpactedSubscriptionObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function FeatureEventOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          feature: createFeatureObject(),
          impacted_item: createImpactedItemObject(),
          impacted_subscription: createImpactedSubscriptionObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createFeatureImpacteditemSubscriptionTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: FeatureEventSample(eventType),

    output_schema: FeatureEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Impacted Subscription
const createImpactedSubscriptionObject = () => ({
  count: 2,

  subscription_ids: ["__dev__KyVn90T9Ur1MOR", "__dev__KyVn90T9Z2NUC1w"],

  download: {
    download_url: "https://example.com/download.json",
    valid_till: 1655969881,
    object: "download",
  },

  object: "impacted_subscription",
});
function ImpactedSubscriptionSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      impacted_subscription: createImpactedSubscriptionObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function ImpactedSubscriptionOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          impacted_subscription: createImpactedSubscriptionObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createImpactedSubscriptionTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: ImpactedSubscriptionSample(eventType),

    output_schema: ImpactedSubscriptionOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//
const createFeatureObject = () => ({
  description: "Integration of Chargebee with Quickbooks",
  id: "fea-4c163c85-f873-46d4-a268-5a80ddf40971",

  levels: [
    {
      name: "Standard",
      value: "enabled",
      level: 1,
      is_unlimited: false,
    },
  ],

  name: "Quickbooks Integration_123",
  object: "feature",
  status: "draft",
  type: "switch",

  unit: "boolean",

  resource_version: 1710140499000,
  updated_at: 1710140499,
  created_at: 1710140499,
});
function FeatureSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      feature: createFeatureObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function FeatureOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          feature: createFeatureObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createFeatureTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: FeatureSample(eventType),

    output_schema: FeatureOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
// Business Entity
const createBusinessEntityObject = () => ({
  id: "__dev__263BEVU6h5FoKt",

  resource_type: "customer",
  reason_code: "Correction",

  created_at: 1608209339,

  destination_business_entity_id: "Entity-2",
  source_business_entity_id: "Entity-1",

  resource_id: "__dev__263BEVU6h5FlTn",
  active_resource_id: "__dev__263BEVU6h5DnYj",

  object: "business_entity",
});
function BusinessEntitySample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      business_entity: createBusinessEntityObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function BusinessEntityOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          business_entity: createBusinessEntityObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createBusinessEntityTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: BusinessEntitySample(eventType),

    output_schema: BusinessEntityOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Item price
function ItemPriceSample(eventType: string) {
  return async (context: AppContext) => {
    const res: any = await makeChargebeeRequest(context, "GET", "item_prices");
    if (res.data?.error) {
      return res;
    }

    if (!res?.data?.list) {
      throw new Error("No sample data found for endpoint: item_prices");
    }

    const merged = deepMergeAll(res.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        item_price: { ...merged.item_price },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function ItemPriceOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const res: any = await makeChargebeeRequest(context, "GET", "item_prices");
      if (res.data?.error) {
        return res;
      }

      if (!res?.data?.list) {
        throw new Error("No sample data found for endpoint: item_prices");
      }

      const merged = deepMergeAll(res.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          item_price: { ...merged.item_price },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createItemPriceTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: ItemPriceSample(eventType),

    output_schema: ItemPriceOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}

//Sales Function
const createSalesOrderObject = () => ({
  id: "so__dev__KyVnQ2UfzGfdlQ",
  version: 1,
  renewed_from_order_id: "so__dev__OLD123",

  created_at: 1742473843,
  updated_at: 1742473843,
  effective_date: 1742377121,
  end_date: 1837071521,

  po_number: "PO-77881",
  meta_data: '{"source":"enterprise","region":"US"}',
  quote_id: "quote_001",
  business_entity_id: "be_global",

  object: "sales_order",
  customer_id: "active_direct",
  subscription_id: "__dev__KyVnQ2UfzGfjCU",
  subscription_ids: ["__dev__KyVnQ2UfzGfjCU"],

  currency_code: "USD",
  status: "active",
  deleted: false,

  payment_configuration: {
    auto_collection: "off",
    payment_source_id: "pm_001",
    payment_intent_id: "pi_001",
    offline_payment_method: "bank_transfer",
  },

  billing_configuration: {
    create_pending_invoices: false,
    invoice_immediately: true,
    first_invoice_pending: false,
    invoice_usages: true,
    net_term_days: 10,
    invoice_date: 1742473843,
    billing_cycles_to_invoice: 1,
    billing_alignment_mode: "immediate",
  },

  renewal_term: {
    end_of_term_action: "renew",
    cancellation_cutoff_period: 7,
    renewal_billing_cycles: 3,
  },

  line_items: [
    {
      id: "so_li_1",
      association_id: "assoc_1",
      item_price_id: "netflix-prepaid-USD-Yearly",
      name: "Netflix Plan",
      quantity: "1",
      unit_price: "100",
      billable_unit_price: "100",
      billable_quantity: "1",
      billable_amount: "100",
      billing_period: 1,
      billing_period_unit: "year",
      service_period_days: 365,
      charge_on_event: "subscription_creation",
      charge_once: false,
      billing_cycles: 12,
      billing_type: "recurring",
      start_date: 1742377121,
      end_date: 1773913121,
      trial_end: 1744979121,
      free_period: 1,
      free_period_unit: "month",
    },
  ],

  line_item_tiers: [
    {
      starting_unit: "1",
      ending_unit: "100",
      price: "100",
      pricing_type: "per_unit",
      package_size: 10,
      line_item_association_id: "assoc_1",
    },
  ],

  credit_lines: [
    {
      amount: "10",
      unit_price: "10",
      quantity: "1",
      line_item_association_id: "assoc_1",
    },
  ],

  discounts: [
    {
      id: "disc_001",
      invoice_name: "10% OFF",
      type: "percentage",
      apply_on: "invoice_amount",
      duration_type: "forever",
      percentage: 10,
      coupon_id: "WELCOME10",
      start_date: 1742377121,
      end_date: 1837071521,
    },
  ],

  shipping_addresses: [
    {
      first_name: "John",
      last_name: "Doe",
      email: "shipping@test.com",
      company: "Shipping Co",
      phone: "+1-111-222-3333",
      line1: "123 Market St",
      line2: "Suite 10",
      line3: "Floor 3",
      city: "San Francisco",
      state_code: "CA",
      state: "California",
      country: "US",
      zip: "94105",
      validation_status: "valid",
    },
  ],

  billing_addresses: [
    {
      first_name: "John",
      last_name: "Doe",
      email: "billing@test.com",
      company: "Billing Co",
      phone: "+1-111-222-3333",
      line1: "123 Market St",
      line2: "Suite 10",
      line3: "Floor 3",
      city: "San Francisco",
      state_code: "CA",
      state: "California",
      country: "US",
      zip: "94105",
      validation_status: "valid",
    },
  ],
});

function SalesOrderSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      sales_order: createSalesOrderObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function SalesOrderOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          sales_order: createSalesOrderObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createSalesOrderTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: SalesOrderSample(eventType),

    output_schema: SalesOrderOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Tax Withheld Event
const createTaxWithheldObject = () => ({
  id: "tax_wh_16BdDXSlbu4uV1Ee6",
  reference_number: "GAPN11000100",
  description: "Contractor payments TDS",

  date: 1585050579,
  amount: 100,

  resource_version: 1585050579123,
  updated_at: 1585050579,

  object: "tax_withheld",
});
function TaxWithheldEventSample(eventType: string) {
  return async (context: AppContext) => {
    const [invRes, cnRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "invoices"),
      makeChargebeeRequest(context, "GET", "credit_notes"),
    ]);
    if (invRes.data?.error) {
      return invRes;
    }
    if (cnRes.data?.error) {
      return cnRes;
    }

    if (!invRes?.data?.list) {
      throw new Error("No sample data found for endpoint: invoices");
    }

    if (!cnRes?.data?.list) {
      throw new Error("No sample data found for endpoint: credit_notes");
    }

    const invData = deepMergeAll(invRes.data.list);
    const cnData = deepMergeAll(cnRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        tax_withheld: createTaxWithheldObject(),
        invoice: { ...invData.invoice },
        credit_note: { ...cnData.credit_note },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function TaxWithheldEventOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [invRes, cnRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "invoices"),
        makeChargebeeRequest(context, "GET", "credit_notes"),
      ]);
      if (invRes.data?.error) {
        return invRes;
      }
      if (cnRes.data?.error) {
        return cnRes;
      }

      if (!invRes?.data?.list || !cnRes?.data?.list) {
        throw new Error("No sample data found for invoices or credit_notes");
      }

      const invData = deepMergeAll(invRes.data.list);
      const cnData = deepMergeAll(cnRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          tax_withheld: createTaxWithheldObject(),
          invoice: { ...invData.invoice },
          credit_note: { ...cnData.credit_note },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createTaxWithheldTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: TaxWithheldEventSample(eventType),

    output_schema: TaxWithheldEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//

//Payment Schedue Scheme
const createPaymentScheduleSchemeObject = () => ({
  id: "__dev__HvFwO7xUND2MBa3x",

  name: "Monthly 3-Part Payment Plan",
  description: "Invoice split into 3 equal monthly payments",

  number_of_schedules: 3,
  period_unit: "month",
  period: 1,

  created_at: 1709371975,
  updated_at: 1709371975,
  resource_version: 1709371975988,

  object: "payment_schedule_scheme",
});
function PaymentScheduleSchemeSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      payment_schedule_scheme: createPaymentScheduleSchemeObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function PaymentScheduleSchemeOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          payment_schedule_scheme: createPaymentScheduleSchemeObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createPaymentScheduleSchemeTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: PaymentScheduleSchemeSample(eventType),

    output_schema: PaymentScheduleSchemeOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
// Price variant

const createPriceVariantObject = () => ({
  id: "germany-berlin",

  name: "Germany Berlin",
  external_name: "Germany",

  variant_group: "geo-pricing-eu",
  description: "Geo-based pricing for Berlin region",

  status: "active",

  created_at: 1709200385,
  updated_at: 1709200385,
  archived_at: null,

  resource_version: 1709200385728,

  business_entity_id: "be_default",

  deleted: false,

  attributes: [
    {
      name: "country",
      value: "germany",
    },
    {
      name: "city",
      value: "berlin",
    },
  ],

  object: "price_variant",
});
function PriceVariantSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      price_variant: createPriceVariantObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function PriceVariantOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          price_variant: createPriceVariantObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createPriceVariantTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: PriceVariantSample(eventType),

    output_schema: PriceVariantOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Recorded purchase
function createRecordedPurchaseObject() {
  return {
    id: "__test__rp_ASDsdfs123ld1",
    customer_id: "__test__XpbTXGTSRp3gEsD8",
    app_id: "__test__aas_sdfwerzx5134",
    source: "apple_app_store",

    status: "completed",

    omnichannel_transaction_id: "__test__ot_LKedfs123ld1",

    linked_omnichannel_subscriptions: [
      {
        omnichannel_subscription_id: "__test__os_AHsdfs123ld1",
      },
    ],

    linked_omnichannel_one_time_orders: [
      {
        omnichannel_one_time_order_id: "__test__oto_KJHdfs123ld1",
      },
    ],

    error_detail: null,

    created_at: 1517487053,
    resource_version: 1517487053123,

    object: "recorded_purchase",
  };
}
function RecordedPurchaseSample(eventType: string) {
  return async (context: AppContext) => {
    const custRes: any = await makeChargebeeRequest(context, "GET", "customers");
    if (custRes.data?.error) {
      return custRes;
    }

    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const custData = deepMergeAll(custRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        recorded_purchase: createRecordedPurchaseObject(),
        customer: { ...custData.customer },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function RecordedPurchaseOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const custRes: any = await makeChargebeeRequest(context, "GET", "customers");
      if (custRes.data?.error) {
        return custRes;
      }

      if (!custRes?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const custData = deepMergeAll(custRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          recorded_purchase: createRecordedPurchaseObject(),
          customer: { ...custData.customer },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createRecordedPurchaseTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: RecordedPurchaseSample(eventType),

    output_schema: RecordedPurchaseOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Payment Event

function PaymentEventSample(eventType: string) {
  return async (context: AppContext) => {
    const [txnRes, invRes, custRes, subRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "transactions"),
      makeChargebeeRequest(context, "GET", "invoices"),
      makeChargebeeRequest(context, "GET", "customers"),
      makeChargebeeRequest(context, "GET", "subscriptions"),
    ]);
    if (txnRes.data?.error) {
      return txnRes;
    }
    if (invRes.data?.error) {
      return invRes;
    }
    if (custRes.data?.error) {
      return custRes;
    }
    if (subRes.data?.error) {
      return subRes;
    }
    if (!txnRes?.data?.list) {
      throw new Error("No sample data found for endpoint: transactions");
    }
    if (!invRes?.data?.list) {
      throw new Error("No sample data found for endpoint: invoices");
    }
    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }
    if (!subRes?.data?.list) {
      throw new Error("No sample data found for endpoint: subscriptions");
    }

    const txnData = deepMergeAll(txnRes.data.list);
    const invData = deepMergeAll(invRes.data.list);
    const custData = deepMergeAll(custRes.data.list);
    const subData = deepMergeAll(subRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        transaction: { ...txnData.transaction },
        invoice: { ...invData.invoice },
        customer: { ...custData.customer },
        subscription: { ...subData.subscription },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function PaymentEventOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [txnRes, invRes, custRes, subRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "transactions"),
        makeChargebeeRequest(context, "GET", "invoices"),
        makeChargebeeRequest(context, "GET", "customers"),
        makeChargebeeRequest(context, "GET", "subscriptions"),
      ]);
      if (txnRes.data?.error) {
        return txnRes;
      }
      if (invRes.data?.error) {
        return invRes;
      }
      if (custRes.data?.error) {
        return custRes;
      }
      if (subRes.data?.error) {
        return subRes;
      }
      if (!txnRes?.data?.list || !invRes?.data?.list || !custRes?.data?.list || !subRes?.data?.list) {
        throw new Error("No sample data found for one or more endpoints");
      }

      const txnData = deepMergeAll(txnRes.data.list);
      const invData = deepMergeAll(invRes.data.list);
      const custData = deepMergeAll(custRes.data.list);
      const subData = deepMergeAll(subRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          transaction: { ...txnData.transaction },
          invoice: { ...invData.invoice },
          customer: { ...custData.customer },
          subscription: { ...subData.subscription },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createPaymentEventTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: PaymentEventSample(eventType),

    output_schema: PaymentEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}

//Payment Schedule
const createPaymentScheduleObject = () => ({
  id: "__dev__3Nl7O2OURL9Suc2r",
  scheme_id: "__dev__3Nl7O2OURL9Ph52C",

  entity_type: "invoice",
  entity_id: "1",

  amount: 450000,
  currency_code: "USD",

  created_at: 1713242812,
  updated_at: 1713242812,
  resource_version: 1713242812987,

  schedule_entries: [
    {
      id: "__dev__3Nl7O2OURL9Sui2s",
      date: 1713242812,
      amount: 150000,
      status: "paid",
      object: "schedule_entry",
    },
  ],

  object: "payment_schedule",
});
function PaymentScheduleSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      payment_schedule: createPaymentScheduleObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function PaymentScheduleOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          payment_schedule: createPaymentScheduleObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createPaymentScheduleTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: PaymentScheduleSample(eventType),

    output_schema: PaymentScheduleOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Feature With Impact Subscription
function FeatureWithImpactedSubscriptionSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      feature: createFeatureObject(),
      impacted_subscription: createImpactedSubscriptionObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function FeatureWithImpactedSubscriptionOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          feature: createFeatureObject(),
          impacted_subscription: createImpactedSubscriptionObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createFeatureWithImpactedSubscriptionTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: FeatureWithImpactedSubscriptionSample(eventType),

    output_schema: FeatureWithImpactedSubscriptionOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//
function CreditNoteSample(eventType: string) {
  return async (context: AppContext) => {
    const res: any = await makeChargebeeRequest(context, "GET", "credit_notes");
    if (res.data?.error) {
      return res;
    }
    if (!res?.data?.list) {
      throw new Error("No sample data found for endpoint: credit_notes");
    }

    const merged = deepMergeAll(res.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        credit_note: { ...merged.credit_note },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
//Mulit Billing
function MultiBillingEventSample(eventType: string) {
  return async (context: AppContext) => {
    const [txnRes, invRes, cnRes, custRes, subRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "transactions"),
      makeChargebeeRequest(context, "GET", "invoices"),
      makeChargebeeRequest(context, "GET", "credit_notes"),
      makeChargebeeRequest(context, "GET", "customers"),
      makeChargebeeRequest(context, "GET", "subscriptions"),
    ]);
    if (txnRes.data?.error) {
      return txnRes;
    }
    if (invRes.data?.error) {
      return invRes;
    }
    if (cnRes.data?.error) {
      return cnRes;
    }
    if (custRes.data?.error) {
      return custRes;
    }
    if (subRes.data?.error) {
      return subRes;
    }

    if (
      !txnRes?.data?.list ||
      !invRes?.data?.list ||
      !cnRes?.data?.list ||
      !custRes?.data?.list ||
      !subRes?.data?.list
    ) {
      throw new Error("No sample data found for one or more endpoints");
    }

    const txnData = deepMergeAll(txnRes.data.list);
    const invData = deepMergeAll(invRes.data.list);
    const cnData = deepMergeAll(cnRes.data.list);
    const custData = deepMergeAll(custRes.data.list);
    const subData = deepMergeAll(subRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        transaction: { ...txnData.transaction },
        invoice: { ...invData.invoice },
        credit_note: { ...cnData.credit_note },
        customer: { ...custData.customer },
        subscription: { ...subData.subscription },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function MultiBillingEventOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [txnRes, invRes, cnRes, custRes, subRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "transactions"),
        makeChargebeeRequest(context, "GET", "invoices"),
        makeChargebeeRequest(context, "GET", "credit_notes"),
        makeChargebeeRequest(context, "GET", "customers"),
        makeChargebeeRequest(context, "GET", "subscriptions"),
      ]);
      if (txnRes.data?.error) {
        return txnRes;
      }
      if (invRes.data?.error) {
        return invRes;
      }
      if (cnRes.data?.error) {
        return cnRes;
      }
      if (custRes.data?.error) {
        return custRes;
      }
      if (subRes.data?.error) {
        return subRes;
      }

      if (
        !txnRes?.data?.list ||
        !invRes?.data?.list ||
        !cnRes?.data?.list ||
        !custRes?.data?.list ||
        !subRes?.data?.list
      ) {
        throw new Error("No sample data found for one or more endpoints");
      }

      const txnData = deepMergeAll(txnRes.data.list);
      const invData = deepMergeAll(invRes.data.list);
      const cnData = deepMergeAll(cnRes.data.list);
      const custData = deepMergeAll(custRes.data.list);
      const subData = deepMergeAll(subRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          transaction: { ...txnData.transaction },
          invoice: { ...invData.invoice },
          credit_note: { ...cnData.credit_note },
          customer: { ...custData.customer },
          subscription: { ...subData.subscription },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createMultiBillingEventTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: MultiBillingEventSample(eventType),

    output_schema: MultiBillingEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//
const createOmnichannelOneTimeOrderObject = () => ({
  id: "__test_oto_HmbXw88UrgaSKYa",
  app_id: "__test_gp_app_Hmdm904Upz2fet9",
  customer_id: "1mLtfx5Urfuna02JE",
  id_at_source: "bhggcokdffngjojmihfobjke",
  origin: "US",
  source: "google_play_store",

  created_at: 1753191402,
  resource_version: 1753191402443,

  object: "omnichannel_one_time_order",

  omnichannel_one_time_order_items: [
    {
      id: "__test_otoi_HmbXw88UrgaSKab",
      item_id_at_source: "coin_pack_100",
      item_type_at_source: "consumable",
      quantity: 1,
      cancelled_at: 1753191500,
      cancellation_reason: "customer_cancelled",
      created_at: 1753191402,
      resource_version: 1753191402445,
      object: "omnichannel_one_time_order_item",
    },
  ],

  purchase_transaction: {
    id: "__test_ot_HmbXw88UrgaSKGZ",
    id_at_source: "GPA.3346-4067-5254-30096",
    app_id: "__test_gp_app_Hmdm904Upz2fet9",

    price_currency: "USD",
    price_units: 5,
    price_nanos: 230000000,

    type: "purchase",
    transacted_at: 1753191346,

    created_at: 1753191402,
    resource_version: 1753191402000,

    object: "omnichannel_transaction",

    linked_omnichannel_subscriptions: [{ omnichannel_subscription_id: "sub_abc123" }],

    linked_omnichannel_one_time_orders: [
      {
        omnichannel_one_time_order_id: "__test_oto_HmbXw88UrgaSKYa",
      },
    ],
  },
});
function OmnichannelOrderEventSample(eventType: string) {
  return async (context: AppContext) => {
    const custRes: any = await makeChargebeeRequest(context, "GET", "customers");
    if (custRes.data?.error) {
      return custRes;
    }

    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const custData = deepMergeAll(custRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        omnichannel_one_time_order: createOmnichannelOneTimeOrderObject(),

        customer: { ...custData.customer },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function OmnichannelOrderEventOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const custRes: any = await makeChargebeeRequest(context, "GET", "customers");
      if (custRes.data?.error) {
        return custRes;
      }

      if (!custRes?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const custData = deepMergeAll(custRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          omnichannel_one_time_order: createOmnichannelOneTimeOrderObject(),

          customer: { ...custData.customer },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function CustomerInvoiceEventSample(eventType: string) {
  return async (context: AppContext) => {
    const [custRes, invRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "customers"),
      makeChargebeeRequest(context, "GET", "invoices"),
    ]);
    if (custRes.data?.error) {
      return custRes;
    }
    if (invRes.data?.error) {
      return invRes;
    }

    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    if (!invRes?.data?.list) {
      throw new Error("No sample data found for endpoint: invoices");
    }

    const custData = deepMergeAll(custRes.data.list);
    const invData = deepMergeAll(invRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        customer: { ...custData.customer },
        invoice: { ...invData.invoice },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
const createUsageFileObject = () => ({
  id: "6fa7df05-9d4a-4c29-a161-bded616459c4",
  name: "usage_events-1743661346062.csv",
  mime_type: "text/csv",

  status: "processing",

  error_code: null,
  error_reason: null,

  total_records_count: 1000,
  processed_records_count: 950,
  failed_records_count: 50,

  file_size_in_bytes: 204800,

  processing_started_at: 1743661500,
  processing_completed_at: 1743661800,

  uploaded_by: "system",
  uploaded_at: 1743661400,

  error_file_path: "s3://chargebee-errors/usage/6fa7df05-errors.csv",
  error_file_url: "https://example-bucket.s3.amazonaws.com/usage-errors.csv",

  upload_details: {
    url: "https://cb-prod-us-e1-fileservice-temporaryfiles-store.s3.amazonaws.com/staged_file/{site}/01JR2NJ25PA7WKQCW5G6H0TR99/usage_events-1743661346062.csv",
    expires_at: 1743662040000,
  },

  object: "usage_file",
});
function UsageFileEventSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      usage_file: createUsageFileObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function UsageFileEventOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          usage_file: createUsageFileObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createUsageFileTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: UsageFileEventSample(eventType),

    output_schema: UsageFileEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}

function CustomerInvoiceEventOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [custRes, invRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "customers"),
        makeChargebeeRequest(context, "GET", "invoices"),
      ]);
      if (custRes.data?.error) {
        return custRes;
      }
      if (invRes.data?.error) {
        return invRes;
      }

      if (!custRes?.data?.list || !invRes?.data?.list) {
        throw new Error("No sample data found for customers or invoices");
      }

      const custData = deepMergeAll(custRes.data.list);
      const invData = deepMergeAll(invRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          customer: { ...custData.customer },
          invoice: { ...invData.invoice },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createCustomerInvoiceTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: CustomerInvoiceEventSample(eventType),

    output_schema: CustomerInvoiceEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}

function createOmnichannelOrderTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: OmnichannelOrderEventSample(eventType),

    output_schema: OmnichannelOrderEventOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
////////////////////////////////////////
//Usage Reminder
function createUsageReminderInfoObject() {
  return {
    usage_date_start: 1740960000,
    usage_date_end: 1743638399,
    object: "usage_reminder_info",
  };
}
function UsageReminderSample(eventType: string) {
  return async (context: AppContext) => {
    const [subRes, custRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "subscriptions"),
      makeChargebeeRequest(context, "GET", "customers"),
    ]);
    if (custRes.data?.error) {
      return custRes;
    }
    if (subRes.data?.error) {
      return subRes;
    }

    if (!subRes?.data?.list) {
      throw new Error("No sample data found for endpoint: subscriptions");
    }

    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const subData = deepMergeAll(subRes.data.list);
    const custData = deepMergeAll(custRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        subscription: { ...subData.subscription },
        customer: { ...custData.customer },
        usage_reminder_info: createUsageReminderInfoObject(),
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function UsageReminderOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [subRes, custRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "subscriptions"),
        makeChargebeeRequest(context, "GET", "customers"),
      ]);

      if (custRes.data?.error) {
        return custRes;
      }
      if (subRes.data?.error) {
        return subRes;
      }

      if (!subRes?.data?.list) {
        throw new Error("No sample data found for endpoint: subscriptions");
      }

      if (!custRes?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const subData = deepMergeAll(subRes.data.list);
      const custData = deepMergeAll(custRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          subscription: { ...subData.subscription },
          customer: { ...custData.customer },
          usage_reminder_info: createUsageReminderInfoObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createUsageReminderTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: UsageReminderSample(eventType),

    output_schema: UsageReminderOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Purchase
function createPurchaseObject() {
  return {
    id: "__test__rHsiT4rY2hC1A",

    customer_id: "__test__rHsiT4rY1zmz",

    created_at: 1651662622,
    modified_at: 1651665622,

    subscription_ids: ["__test__rHsiT4rY2Lr12", "__test__rHsiT4rY2Lr34"],

    invoice_ids: ["__demo_inv__1", "__demo_inv__2"],

    object: "purchase",
  };
}
function PurchaseSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      purchase: createPurchaseObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function PurchaseOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          purchase: createPurchaseObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createPurchaseTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: PurchaseSample(eventType),

    output_schema: PurchaseOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Credit Note
function CreditNoteOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const res: any = await makeChargebeeRequest(context, "GET", "credit_notes");
      if (res.data?.error) {
        return res;
      }

      if (!res?.data?.list) {
        throw new Error("No sample data found for endpoint: credit_notes");
      }

      const merged = deepMergeAll(res.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          credit_note: { ...merged.credit_note },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createCreditNoteTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,

    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: CreditNoteSample(eventType),

    output_schema: CreditNoteOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
//Promotional Credit
function createPromotionalCreditTrigger(
  eventType: string,
  meta: {
    name: string;
    title: string;
    subtitle: string;
    description: string;
    help: string;
  }
) {
  return {
    id: eventType,
    name: meta.name,
    title: meta.title,
    subtitle: meta.subtitle,
    description: meta.description,
    help: meta.help,

    config_fields: cbConfigFields(),

    sample: PromotionalCreditSample(eventType),

    output_schema: PromotionalCreditOutputSchema(eventType),

    ...createChargebeeWebhookBase(eventType),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventType),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventType),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventType),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventType),

    webhook_notification: cbNotification,
  } as any;
}
function PromotionalCreditSample(eventType: string) {
  return async (context: AppContext) => {
    const result: any = await makeChargebeeRequest(context, "GET", "customers");
    if (result.data?.error) {
      return result;
    }
    if (!result?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const data = deepMergeAll(result.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        customer: {
          ...data.customer,
        },

        promotional_credit: {
          amount: 100,
          closing_balance: 100,
          created_at: 1770873059,
          credit_type: "general",
          amount_in_decimal: "",
          reference: "",
          done_by: "",
          business_entity_id: "",
          currency_code: "USD",
          customer_id: data.customer?.id || "cbdemo_customer",
          description: "Add promotional credits",
          id: "pc_demo_id",
          object: "promotional_credit",
          type: "increment",
        },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function PromotionalCreditOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const result: any = await makeChargebeeRequest(context, "GET", "customers");
      if (result.data?.error) {
        return result;
      }
      if (!result?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const data = deepMergeAll(result.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          customer: {
            ...data.customer,
          },

          promotional_credit: {
            amount: 100,
            closing_balance: 100,
            created_at: 1770873059,
            credit_type: "general",
            amount_in_decimal: "",
            reference: "",
            done_by: "",
            business_entity_id: "",
            currency_code: "USD",
            customer_id: data.customer?.id || "cbdemo_customer",
            description: "Add promotional credits",
            id: "pc_demo_id",
            object: "promotional_credit",
            type: "increment",
          },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
//Subscription with Customer Invoice
function SubscriptionWithCustomerInvoiceSample(eventType: string) {
  return async (context: AppContext) => {
    const [subRes, custRes, invRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "subscriptions"),
      makeChargebeeRequest(context, "GET", "customers"),
      makeChargebeeRequest(context, "GET", "invoices"),
    ]);
    if (subRes.data?.error) {
      return subRes;
    }
    if (custRes.data?.error) {
      return custRes;
    }
    if (invRes.data?.error) {
      return invRes;
    }

    if (!subRes?.data?.list) {
      throw new Error("No sample data found for endpoint: subscriptions");
    }
    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }
    if (!invRes?.data?.list) {
      throw new Error("No sample data found for endpoint: invoices");
    }

    const subData = deepMergeAll(subRes.data.list);
    const custData = deepMergeAll(custRes.data.list);
    const invData = deepMergeAll(invRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        subscription: { ...subData.subscription },
        customer: { ...custData.customer },
        invoice: { ...invData.invoice },
        card: card,
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
const card = {
  object: "card",
  payment_source_id: "pm_AzqTlqVBMpTztMzH",
  status: "valid",
  gateway: "chargebee",
  gateway_account_id: "gw_16BaqtVAzCoV0eh",
  ref_tx_id: null,
  first_name: "pk",
  last_name: "ak",
  iin: "411111",
  last4: "1111",
  card_type: "visa",
  funding_type: "credit",
  expiry_month: 11,
  expiry_year: 2027,
  issuing_country: null,
  billing_addr1: "sample",
  billing_addr2: "sample 2",
  billing_city: "New York",
  billing_state_code: "NY",
  billing_state: "New York",
  billing_country: "US",
  billing_zip: "10001",
  created_at: 1771222113,
  resource_version: 1771222113712,
  updated_at: 1771222113,
  ip_address: null,
  powered_by: "card",
  customer_id: "AzqTlqVBMpTz5MzG",
  masked_number: "************1111",
};
function SubscriptionWithCustomerInvoiceOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [subRes, custRes, invRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "subscriptions"),
        makeChargebeeRequest(context, "GET", "customers"),
        makeChargebeeRequest(context, "GET", "invoices"),
      ]);
      if (subRes.data?.error) {
        return subRes;
      }
      if (custRes.data?.error) {
        return custRes;
      }
      if (invRes.data?.error) {
        return invRes;
      }

      if (!subRes?.data?.list) {
        throw new Error("No sample data found for endpoint: subscriptions");
      }
      if (!custRes?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }
      if (!invRes?.data?.list) {
        throw new Error("No sample data found for endpoint: invoices");
      }

      const subData = deepMergeAll(subRes.data.list);
      const custData = deepMergeAll(custRes.data.list);
      const invData = deepMergeAll(invRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          subscription: { ...subData.subscription },
          customer: { ...custData.customer },
          invoice: { ...invData.invoice },
          card: card,
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
//Subscription With Customer
function SubscriptionWithCustomerOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const [subRes, custRes]: any = await Promise.all([
        makeChargebeeRequest(context, "GET", "subscriptions"),
        makeChargebeeRequest(context, "GET", "customers"),
      ]);
      if (subRes.data?.error) {
        return subRes;
      }
      if (custRes.data?.error) {
        return custRes;
      }

      if (!subRes?.data?.list) {
        throw new Error("No sample data found for endpoint: subscriptions");
      }
      if (!custRes?.data?.list) {
        throw new Error("No sample data found for endpoint: customers");
      }

      const subData = deepMergeAll(subRes.data.list);
      const custData = deepMergeAll(custRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          subscription: { ...subData.subscription },
          customer: { ...custData.customer },
          card: card,
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function SubscriptionWithCustomerSample(eventType: string) {
  return async (context: AppContext) => {
    const [subRes, custRes]: any = await Promise.all([
      makeChargebeeRequest(context, "GET", "subscriptions"),
      makeChargebeeRequest(context, "GET", "customers"),
    ]);

    if (subRes.data?.error) {
      return subRes;
    }
    if (custRes.data?.error) {
      return custRes;
    }

    if (!subRes?.data?.list) {
      throw new Error("No sample data found for endpoint: subscriptions");
    }
    if (!custRes?.data?.list) {
      throw new Error("No sample data found for endpoint: customers");
    }

    const subData = deepMergeAll(subRes.data.list);
    const custData = deepMergeAll(custRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        subscription: { ...subData.subscription },
        customer: { ...custData.customer },
        card: card,
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
//Subscription Only
function SubscriptionOnlySample(eventType: string) {
  return async (context: AppContext) => {
    const subRes: any = await makeChargebeeRequest(context, "GET", "subscriptions");
    if (subRes.data?.error) {
      return subRes;
    }

    if (!subRes?.data?.list) {
      throw new Error("No sample data found for endpoint: subscriptions");
    }

    const subData = deepMergeAll(subRes.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        subscription: { ...subData.subscription },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function SubscriptionOnlyOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const subRes: any = await makeChargebeeRequest(context, "GET", "subscriptions");
      if (subRes.data?.error) {
        return subRes;
      }

      if (!subRes?.data?.list) {
        throw new Error("No sample data found for endpoint: subscriptions");
      }

      const subData = deepMergeAll(subRes.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          subscription: { ...subData.subscription },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createSubscriptionOnlyTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: SubscriptionOnlySample(eventName),

    output_schema: SubscriptionOnlyOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}

//Transaction
function TransactionSample(eventType: string) {
  return async (context: AppContext) => {
    const result: any = await makeChargebeeRequest(context, "GET", "transactions");
    if (result.data?.error) {
      return result;
    }

    if (!result?.data?.list) {
      throw new Error("No sample data found for endpoint: transactions");
    }

    const data = deepMergeAll(result.data.list);

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        transaction: {
          ...data.transaction,
        },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function TransactionOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      const result: any = await makeChargebeeRequest(context, "GET", "transactions");
      if (result.data?.error) {
        return result;
      }

      if (!result?.data?.list) {
        throw new Error("No sample data found for endpoint: transactions");
      }

      const data = deepMergeAll(result.data.list);

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          transaction: {
            ...data.transaction,
          },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createTransactionTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: TransactionSample(eventName),

    output_schema: TransactionOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
//BusinessEntityTransferSubscription
function BusinessEntityTransferSubscriptionOutputSchema(eventType: string) {
  return {
    fields: async (context: AppContext) => {
      // Only fetch subscription dynamically
      const subRes: any = await makeChargebeeRequest(context, "GET", "subscriptions");
      if (subRes.data?.error) {
        return subRes;
      }
      if (!subRes?.data?.list) {
        throw new Error("No sample data found for endpoint: subscriptions");
      }

      const subData = deepMergeAll(subRes.data.list);

      // Static business entity transfer sample
      const businessTransferSample = {
        id: "__dev__263BEVU6h5FkGm",
        resource_type: "customer",
        reason_code: "correction",
        created_at: 1710140499,
        object: "business_entity_transfer",
        destination_business_entity_id: "2",
        source_business_entity_id: "1",
        resource_id: "__dev__263BEVU6h5FlTn",
        active_resource_id: "__dev__263BEVU6h5DnYj",
      };

      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",
        object: "event",
        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          business_entity_transfer: businessTransferSample,
          subscription: {
            ...subData.subscription,
          },
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function BusinessEntityTransferSubscriptionSample(eventType: string) {
  return async (context: AppContext) => {
    // Fetch subscription dynamically
    const subRes: any = await makeChargebeeRequest(context, "GET", "subscriptions");
    if (subRes.data?.error) {
      return subRes;
    }

    if (!subRes?.data?.list) {
      throw new Error("No sample data found for endpoint: subscriptions");
    }

    const subData = deepMergeAll(subRes.data.list);

    // Static business entity transfer sample
    const businessTransferSample = {
      id: "__dev__263BEVU6h5FkGm",
      resource_type: "customer",
      reason_code: "correction",
      created_at: 1710140499,
      object: "business_entity_transfer",
      destination_business_entity_id: "2",
      source_business_entity_id: "1",
      resource_id: "__dev__263BEVU6h5FlTn",
      active_resource_id: "__dev__263BEVU6h5DnYj",
    };

    return {
      id: "ev_XXXXXXXXXXXX",
      occurred_at: 1770873059,
      source: "api",

      object: "event",

      api_version: "v2",
      event_type: eventType,
      webhook_status: "not_configured",

      content: {
        business_entity_transfer: businessTransferSample,
        subscription: {
          ...subData.subscription,
        },
      },

      webhooks: [
        {
          id: "",
          webhook_status: "not_configured",
          object: "webhook",
        },
      ],
    };
  };
}
function createBusinessEntityTransferSubscriptionTrigger(eventName: string, meta: any) {
  return {
    id: eventName,
    ...meta,

    config_fields: cbConfigFields(),

    sample: BusinessEntityTransferSubscriptionSample(eventName),

    output_schema: BusinessEntityTransferSubscriptionOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
//Ramp
function RampSample(eventType: string) {
  return async () => ({
    id: "ev_XXXXXXXXXXXX",
    occurred_at: 1770873059,
    source: "api",

    object: "event",

    api_version: "v2",
    event_type: eventType,
    webhook_status: "not_configured",

    content: {
      ramp: createRampObject(),
    },

    webhooks: [
      {
        id: "",
        webhook_status: "not_configured",
        object: "webhook",
      },
    ],
  });
}
function RampOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "ev_XXXXXXXXXXXX",
        occurred_at: 1770873059,
        source: "api",

        object: "event",

        api_version: "v2",
        event_type: eventType,
        webhook_status: "not_configured",

        content: {
          ramp: createRampObject(),
        },

        webhooks: [
          {
            id: "",
            webhook_status: "not_configured",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createRampObject() {
  return {
    id: "ramp_001",
    description: "Scheduled pricing change",
    subscription_id: "sub_001",

    effective_from: 1770873059,
    status: "scheduled",

    created_at: 1770873059,
    resource_version: 1770873059000,
    updated_at: 1770873059,

    items_to_remove: "plan_old",
    coupons_to_remove: "OLDCOUPON",
    discounts_to_remove: "disc_old",

    deleted: false,

    items_to_add: [
      {
        item_price_id: "plan_basic",
        item_type: "plan",

        quantity: 1,
        quantity_in_decimal: "1.0",

        unit_price: 1000,
        unit_price_in_decimal: "10.00",

        amount: 1000,
        amount_in_decimal: "10.00",

        free_quantity: 0,
        free_quantity_in_decimal: "0",

        billing_cycles: 12,
        service_period_days: 30,

        metered_quantity: "0",

        charge_once: false,
        charge_on_option: "on_event",
        charge_on_event: "subscription_activation",
      },
    ],

    items_to_update: [
      {
        item_price_id: "addon_storage",
        item_type: "addon",

        quantity: 5,
        quantity_in_decimal: "5.0",

        unit_price: 200,
        unit_price_in_decimal: "2.00",

        amount: 1000,
        amount_in_decimal: "10.00",

        free_quantity: 0,
        free_quantity_in_decimal: "0",

        billing_cycles: 12,
        service_period_days: 30,

        metered_quantity: "0",

        charge_once: false,
        charge_on_option: "immediately",
        charge_on_event: "subscription_activation",
      },
    ],

    coupons_to_add: [
      {
        coupon_id: "NEWUSER10",
        apply_till: 1773475059,
      },
    ],

    discounts_to_add: [
      {
        id: "disc_001",
        invoice_name: "10% Off",

        type: "percentage",
        percentage: 10,
        amount: 0,

        duration_type: "limited_period",
        period: 3,
        period_unit: "month",

        included_in_mrr: true,

        apply_on: "specific_item_price",
        item_price_id: "plan_basic",

        created_at: 1770873059,

        item_tiers: [
          {
            item_price_id: "plan_basic",
            starting_unit: 1,
            ending_unit: 100,

            price: 500,
            price_in_decimal: "5.00",

            starting_unit_in_decimal: "1",
            ending_unit_in_decimal: "100",

            pricing_type: "per_unit",
            package_size: 1,

            index: 0,
          },
        ],
      },
    ],

    contract_term: {
      cancellation_cutoff_period: 7,
      renewal_billing_cycles: 12,
      action_at_term_end: "renew_once",
    },

    status_transition_reason: {
      code: "subscription_updated",
      message: "Subscription modified, ramp moved to draft",
    },

    object: "ramp",
  };
}
function createRampTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: RampSample(eventName),

    output_schema: RampOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
//Empty
function EmptyEventSample(eventType: string) {
  return async () => ({
    id: "",
    occurred_at: 0,
    source: "",

    object: "event",

    api_version: "",
    event_type: eventType,
    webhook_status: "",

    content: {},

    webhooks: [
      {
        id: "",
        webhook_status: "",
        object: "webhook",
      },
    ],
  });
}
function unbilledEventOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "",
        occurred_at: 0,
        source: "",

        object: "event",

        api_version: "",
        event_type: eventType,
        webhook_status: "",

        content: { unbilled_charges: unbilled },

        webhooks: [
          {
            id: "",
            webhook_status: "",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createEmptyEventTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: EmptyEventSample(eventName),

    output_schema: EmptyEventOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
const unbilled = [
  {
    id: "li_AzyvSbVBSRTeNiX",
    amount: 14100,
    object: "unbilled_charge",
    date_to: 1776402613,
    deleted: false,
    quantity: 1,
    date_from: 1773724213,
    entity_id: "cbdemo_enterprise-suite-monthly",
    is_voided: false,
    updated_at: 1771305050,
    customer_id: "cbdemo_alex",
    description: "Enterprise Suite Monthly",
    entity_type: "plan_item_price",
    unit_amount: 14100,
    currency_code: "INR",
    pricing_model: "flat_fee",
    discount_amount: 0,
    subscription_id: "AzqDCCVBSRK6Aar",
    is_advance_charge: true,
  },
];
function unbilledEventSample(eventType: string) {
  return async () => ({
    id: "",
    occurred_at: 0,
    source: "",

    object: "event",

    api_version: "",
    event_type: eventType,
    webhook_status: "",

    content: { unbilled_charges: unbilled },

    webhooks: [
      {
        id: "",
        webhook_status: "",
        object: "webhook",
      },
    ],
  });
}
function EmptyEventOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "",
        occurred_at: 0,
        source: "",

        object: "event",

        api_version: "",
        event_type: eventType,
        webhook_status: "",

        content: {},

        webhooks: [
          {
            id: "",
            webhook_status: "",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createunbilledEventTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: unbilledEventSample(eventName),

    output_schema: unbilledEventOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
const subscription_entitlements = {
  subscription_id: "AzykrEVAzELpKZE",
  subscription_entitlements: [
    {
      subscription_id: "AzykrEVAzELpKZE",
      feature_id: "cbdemo_ticketing_module",
      feature_name: "Ticketing Module",
      feature_description: "Core ticketing and case management system",
      feature_type: "SWITCH",
      value: "true",
      name: "Available",
      is_overridden: false,
      is_enabled: true,
    },
  ],
  has_next: false,
  resource_version: 1770873409099,
};
function subscription_entitlementsEventSample(eventType: string) {
  return async () => ({
    id: "",
    occurred_at: 0,
    source: "",

    object: "event",

    api_version: "",
    event_type: eventType,
    webhook_status: "",

    content: {
      subscription_entitlements_created_detail: subscription_entitlements,
    },

    webhooks: [
      {
        id: "",
        webhook_status: "",
        object: "webhook",
      },
    ],
  });
}
function createsubscription_entitlementsEventTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: subscription_entitlementsEventSample(eventName),

    output_schema: subscription_entitlementstOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
function payment_intentEventSample(eventType: string) {
  return async () => ({
    id: "",
    occurred_at: 0,
    source: "",

    object: "event",

    api_version: "",
    event_type: eventType,
    webhook_status: "",

    content: { payment_intent: payment_intent },

    webhooks: [
      {
        id: "",
        webhook_status: "",
        object: "webhook",
      },
    ],
  });
}
function payment_intentOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "",
        occurred_at: 0,
        source: "",

        object: "event",

        api_version: "",
        event_type: eventType,
        webhook_status: "",

        content: { payment_intent: payment_intent },

        webhooks: [
          {
            id: "",
            webhook_status: "",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
const payment_intent = {
  id: "AzyZg3VB13yPZjupb6R9PM7gcu91FOk7lAFW1kLcYFoQGMPKp",
  status: "inited",
  amount: 55,
  gateway_account_id: "gw_16BaqtVAzCoV0eh",
  expires_at: 1770902287,
  payment_method_type: "card",
  created_at: 1770900487,
  modified_at: 1770900487,
  updated_at: 1770900487,
  resource_version: 1770900487812,
  object: "payment_intent",
  currency_code: "INR",
  gateway: "chargebee",
};
function subscription_entitlementstOutputSchema(eventType: string) {
  return {
    fields: async () => {
      const sample = {
        id: "",
        occurred_at: 0,
        source: "",

        object: "event",

        api_version: "",
        event_type: eventType,
        webhook_status: "",

        content: {
          subscription_entitlements_created_detail: subscription_entitlements,
        },

        webhooks: [
          {
            id: "",
            webhook_status: "",
            object: "webhook",
          },
        ],
      };

      return GenerateSchema(sample);
    },
  };
}
function createpayment_intensEventTrigger(eventName: string, meta: any) {
  return {
    id: eventName,

    ...meta,

    config_fields: cbConfigFields(),

    sample: payment_intentEventSample(eventName),

    output_schema: payment_intentOutputSchema(eventName),

    ...createChargebeeWebhookBase(eventName),

    webhook_subscribe: (ctx: AppContext) => cbSubscribe(ctx, eventName),

    addEvent: (ctx: AppContext) => cbAddEvent(ctx, eventName),

    removeEvent: (ctx: AppContext) => cbRemoveEvent(ctx, eventName),

    webhook_unsubscribe: (ctx: AppContext) => cbUnsubscribe(ctx),

    webhook_refresh: (ctx: AppContext) => cbRefresh(ctx, eventName),

    webhook_notification: cbNotification,
  };
}
//Main Modules

const actionsMap: any = {
  get_mrr_update: {
    id: "get_mrr_update",
    name: "Get MRR Update",
    title: "Get MRR Update",
    subtitle: "Calculate MRR impact for a Chargebee event.",
    description:
      "Retrieves a Chargebee event by ID and calculates the MRR impact, subscription cycle, unpaid invoices, and renewal details.",
    display_priority: 1,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    config_fields: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "eventId",
          label: "Event ID",
          type: "string",
          optional: false,
          hint: "Chargebee event ID (example: ev_1234abcd)",
        },
      ],
    },

    output_schema: {
      fields: async () => {
        return GenerateSchema({
          mrrImpact: -0.01,
          mrrSubstatus: "Downgrade",
          activatedAt: 203,
          isTrialCanceled: "false",
          finalMrr: 0,
          subscriptionCycle: "Monthly",
          unpaidInvoice: 1,
          subscriptionPeriod: 3,
          renewalDate: "2024-05-05",
          eventId: "ev_xxx",
          subscriptionId: "sub_xxx",
        });
      },
    },
    execute: async (context: AppContext) => {
      try {
        const { eventId } = context.payload.data || {};

        /* =========================================================
       🔹 VALIDATION
    ========================================================= */
        if (!eventId) {
          return {
            statusCode: 400,
            data: { error: "Event ID is required." },
          };
        }

        /* =========================================================
       🔹 STEP 1 — FETCH EVENT
    ========================================================= */
        const eventRes: any = await makeChargebeeRequest(context, "GET", `events/${eventId}`);

        if (eventRes?.data?.error) return eventRes;

        const event = eventRes.data.event;
        const subscription = event?.content?.subscription;

        // if (!subscription) {
        //   return {
        //     statusCode: 200,
        //     data: { error: "No subscription data found in event." },
        //   };
        // }

        let mrrImpact2 = 0;

        /* =========================================================
       🔹 STEP 2 — RENEWED EVENT MRR IMPACT
    ========================================================= */
        if (event.event_type === "subscription_renewed") {
          const invRes: any = await makeChargebeeRequest(
            context,
            "GET",
            `invoices?subscription_id[is]=${subscription?.id}&limit=25&sort_by[desc]=date`
          );

          const list = invRes?.data?.list || [];

          if (list.length > 0) {
            const newMrr2 = list[0].invoice.amount_paid + list[0].invoice.amount_due;

            const remaining = list.slice(1);

            let oldMrr2 = 0;
            for (const e of remaining) {
              if (e.invoice.amount_paid > 0) {
                oldMrr2 = e.invoice.amount_paid;
                break;
              }
            }

            mrrImpact2 = newMrr2 - oldMrr2;
          }
        }

        /* =========================================================
       🔹 STEP 3 — TRIAL CANCEL CHECK
    ========================================================= */
        let isTrialCanceled = false;

        if (event.event_type === "subscription_cancelled") {
          const trEnd = subscription?.trial_end;
          const canEnd = subscription?.cancelled_at;

          if (trEnd && canEnd) {
            const trEnd2 = Math.floor(trEnd / 100) * 100;
            const canEnd2 = Math.floor(canEnd / 100) * 100;

            const cond1 = trEnd2 === canEnd2;
            const cond2 = Math.abs(Math.floor(trEnd / 60) - Math.floor(canEnd / 60)) <= 1;

            isTrialCanceled = cond1 || cond2;
          }
        }

        /* =========================================================
       🔹 STEP 4 — BILLING CYCLE
    ========================================================= */
        const period = subscription?.billing_period;

        let cycle = subscription?.billing_period_unit === "month" ? "Monthly" : "Yearly";

        if (period === 3 && cycle === "Monthly") cycle = "Quarterly";
        if (period === 6 && cycle === "Monthly") cycle = "Half Yearly";

        /* =========================================================
       🔹 STEP 5 — ACTIVATED DAYS AGO
    ========================================================= */
        let activatedAt = subscription?.activated_at
          ? Math.floor((Date.now() - subscription?.activated_at * 1000) / 86400000)
          : 0;

        /* =========================================================
       🔹 STEP 6 — NEXT RENEWAL DATE
    ========================================================= */
        const renewalDateObj = new Date(subscription?.next_billing_at * 1000);

        const renewalDate = `${renewalDateObj.getFullYear()}-${String(renewalDateObj.getMonth() + 1).padStart(
          2,
          "0"
        )}-${String(renewalDateObj.getDate()).padStart(2, "0")}`;

        /* =========================================================
       🔹 STEP 7 — FETCH INVOICES
    ========================================================= */
        let invoiceArr: any[] = [];

        if (event.event_type === "invoice_generated") {
          const invRes: any = await makeChargebeeRequest(
            context,
            "GET",
            `invoices?customer_id[is]=${event.content.invoice.customer_id}&limit=25&sort_by[desc]=date`
          );

          invoiceArr =
            invRes?.data?.list?.filter(
              (v: any) => v.invoice.status === "payment_due" || v.invoice.status === "not_paid"
            ) || [];
        } else {
          const invRes: any = await makeChargebeeRequest(
            context,
            "GET",
            `invoices?subscription_id[is]=${subscription?.id}&limit=25&sort_by[desc]=date`
          );

          invoiceArr =
            invRes?.data?.list?.filter(
              (v: any) => v.invoice.status === "payment_due" || v.invoice.status === "not_paid"
            ) || [];
        }

        /* =========================================================
       🔹 STEP 8 — FETCH SUBSCRIPTION DETAILS
    ========================================================= */
        const subRes: any = await makeChargebeeRequest(context, "GET", `subscriptions/${subscription?.id}`);

        const newMrr = subRes?.data?.subscription?.mrr || 0;

        /* =========================================================
       🔹 STEP 9 — OLD MRR CALCULATION
    ========================================================= */
        let oldMrr = subscription?.mrr || 0;

        if (event.event_type === "subscription_cancelled") {
          const items = subscription.subscription_items || [];

          const freq = subscription.billing_period_unit === "month" ? 1 : 12;

          oldMrr = items.reduce((sum: number, i: any) => sum + i.amount, 0) / (subscription.billing_period * freq);

          /* 🔹 Coupon Discount Adjustment */
          if (subscription?.coupons?.length) {
            try {
              const couponRes: any = await makeChargebeeRequest(
                context,
                "GET",
                `coupons/${subscription.coupons[0].coupon_id}`
              );

              const discountPercentage = couponRes?.data?.coupon?.discount_percentage || 0;

              const discountedAmount = oldMrr * (discountPercentage / 100);

              oldMrr = Math.ceil(oldMrr - discountedAmount);
            } catch (e) {
              // ignore coupon errors (same as V2)
            }
          }
        }

        /* =========================================================
       🔹 STEP 10 — FINAL MRR IMPACT
    ========================================================= */
        const mrrImpact = event.event_type === "subscription_renewed" ? mrrImpact2 : newMrr - oldMrr;

        let mrrSubstatus = "No Change";

        if (mrrImpact > 0) mrrSubstatus = "Upgrade";
        if (mrrImpact < 0) mrrSubstatus = "Downgrade";

        /* =========================================================
       🔹 FINAL RESPONSE
    ========================================================= */
        return {
          statusCode: 200,
          data: {
            mrrImpact,
            mrrSubstatus,
            activatedAt,
            isTrialCanceled: String(isTrialCanceled),
            finalMrr: newMrr,
            unpaidInvoice: invoiceArr.length,
            subscriptionCycle: cycle,
            subscriptionPeriod: period,
            renewalDate,
            eventId,
            subscriptionId: subscription?.id,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Get MRR Update");
      }
    },
  },
  subscription_mrr_change: {
    id: "subscription_mrr_change",
    name: "Subscription MRR Change",
    title: "Subscription MRR Change",
    description: "Calculates MRR change using the latest two invoices of a subscription.",

    /* =========================================================
     🔹 INPUT SCHEMA
  ========================================================= */
    input_schema: {
      fields: async () => [
        {
          name: "subscriptionId",
          label: "Subscription ID",
          type: "string",
          optional: false,
          control_type: "text",
        },
      ],
    },

    /* =========================================================
     🔹 EXECUTE
  ========================================================= */
    execute: async (context: AppContext) => {
      try {
        const { subscriptionId } = context.payload.data || {};

        if (!subscriptionId) {
          return {
            statusCode: 400,
            data: { error: "Subscription ID is required." },
          };
        }

        /* 🔹 Fetch latest 2 invoices */
        const invoiceRes: any = await makeChargebeeRequest(
          context,
          "GET",
          `invoices?subscription_id[is]=${subscriptionId}&limit=2&sort_by[desc]=date`
        );
        if (invoiceRes?.data.list.length === 0) {
          throw new Error(`Not enough invoices for the given Subscription ID`);
        }
        if (invoiceRes?.data?.error) return invoiceRes;

        const list = invoiceRes?.data?.list || [];

        if (list.length < 2) {
          return {
            statusCode: 200,
            data: {
              error: "Not enough invoice history to calculate MRR change.",
            },
          };
        }

        /* 🔹 MRR Impact Calculation */
        const latest = list[0].invoice.total;
        const previous = list[1].invoice.total;

        const mrrImpact = (latest - previous) / 100;

        let mrrSubstatus = "No Change";
        if (mrrImpact > 0) mrrSubstatus = "Upgrade";
        if (mrrImpact < 0) mrrSubstatus = "Downgrade";

        return {
          statusCode: 200,
          data: {
            mrrImpact,
            mrrSubstatus,
            subscriptionId,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Subscription MRR Change");
      }
    },

    /* =========================================================
     🔹 OUTPUT SCHEMA
  ========================================================= */
    output_schema: {
      fields: async () => [
        { name: "mrrImpact", type: "number", label: "MRR Impact" },
        { name: "mrrSubstatus", type: "string", label: "MRR SubStatus" },
        { name: "subscriptionId", type: "string", label: "Subscription ID" },
      ],
    },
  },

  search_customers: {
    id: "search_customers",
    name: "Search Customers",
    title: "Search Customers",
    subtitle: "Retrieve a list of customers based on search criteria.",
    description: "Fetches a list of customers from Chargebee based on dynamic search filters.",
    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: {
      fields: async () => [
        {
          name: "search_by",
          label: "Search By",
          type: "string",
          control_type: "select",
          optional: false,
          pick_list: [
            { label: "Customer ID", value: "id" },
            { label: "First Name", value: "first_name" },
            { label: "Last Name", value: "last_name" },
            { label: "Email", value: "email" },
            { label: "Created At", value: "created_at" },
            { label: "Updated At", value: "updated_at" },
            { label: "Phone Number", value: "phone" },
            { label: "Company", value: "company" },
          ],
        },
      ],
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const searchBy: any = context.payload?.config_fields?.search_by;
        let conditionOptions: any = [];
        let label = "Search Value";

        // Define condition options based on the selected search_by field
        if (["id"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },
            { label: "in", value: "in" },
            { label: "not in", value: "not_in" },
          ];
        } else if (["first_name", "last_name", "email", "company", "phone"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },
            { label: "Is present", value: "is_present" },
          ];
        } else if (["created_at", "updated_at"].includes(searchBy)) {
          conditionOptions = [
            { label: "after", value: "after" },
            { label: "before", value: "before" },
            { label: "on", value: "on" },
            { label: "between", value: "between" },
          ];
        }

        // Dynamically adjust the label based on searchBy
        label = searchBy ? `Enter ${searchBy}` : "Search Value";

        return [
          {
            name: "condition",
            label: "Condition",
            type: "string",
            control_type: "select",
            optional: false,
            pick_list: conditionOptions,
          },
          {
            name: "search_value",
            label: label,
            type: "string",
            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "customers?limit=100");
        if (result?.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: customers`);
        }
        const data = deepMergeAll(result?.data?.list);
        return GenerateSchema({
          customers: [{ ...data?.customer, card: data.card }],
          dataFound: true,
        });
      },
    },
    execute: async (context: AppContext) => {
      try {
        const { search_by } = context.payload.config_fields || {};
        const { condition, search_value }: any = context.payload.data || {};

        // 🧱 Validate input
        if (!search_by || !condition || !search_value) {
          return {
            statusCode: 400,
            data: { error: "Search field, condition, and value are required." },
          };
        }

        let allCustomers: any[] = []; // To store all customers from multiple pages
        let nextOffset: string | undefined = undefined; // To store the next offset for pagination

        // 🌐 Pagination loop: Fetch customers page by page
        do {
          const queryParams = new URLSearchParams();
          queryParams.append("limit", "100");
          queryParams.append(`${search_by}[${condition}]`, search_value);

          if (nextOffset) {
            queryParams.append("offset", nextOffset); // Add offset if it's available
          }

          // Fetch the customer list
          const result: any = await makeChargebeeRequest(context, "GET", `customers?${queryParams.toString()}`);

          // Handle API-level errors
          if (result.data?.error) {
            if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
              return {
                statusCode: 200,
                data: { dataFound: false },
              };
            }
            return result;
          }
          if (result.data.list.length === 0) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }
          // 🧱 Handle empty or unexpected responses
          if (!result.data || !result.data.list) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          // ✅ Success — Add the current page's customers to the list
          //  allCustomers = [...allCustomers, ...result.data.list.map((item: any) => item.customer)];
          allCustomers = [
            ...allCustomers,
            ...result.data.list.map((item: any) => {
              const customer = item.customer;
              if (item.card) {
                customer.card = item.card; // Add card data to the customer
              }

              return customer;
            }),
          ];

          // Check if there is a next_offset for pagination
          nextOffset = result.data.next_offset || undefined;
        } while (nextOffset); // Continue fetching while there is a next_offset

        // Return all the customers
        return {
          statusCode: 200,
          data: {
            customers: allCustomers,
            dataFound: true,
          },
        };
      } catch (err: any) {
        // Catch unexpected errors during execution and pass to a generic error handler
        return handleActionError(err, context, "Search Customers");
      }
    },
  }, //done
  search_subscriptions: {
    id: "search_subscriptions",
    name: "Search Subscriptions",
    title: "Search Subscriptions",
    subtitle: "Retrieve a list of subscriptions based on search criteria.",
    description: "Fetches a list of subscriptions from Chargebee based on dynamic search filters.",
    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    // Config fields - dropdown to choose the search field
    config_fields: {
      fields: async () => [
        {
          name: "search_by",
          label: "Search By",
          type: "string",
          control_type: "select",
          optional: false,
          pick_list: [
            { label: "ID", value: "id" },

            { label: "Customer ID", value: "customer_id" },
            { label: "Item ID", value: "item_id" },
            { label: "Item  Price ID", value: "item_price_id" },

            { label: "Created At", value: "created_at" },
            { label: "Activated At", value: "activated_at" },
            { label: "Next Billing At", value: "next_billing_at" },
            { label: "Cancelled At", value: "cancelled_at" },

            { label: "Updated At", value: "updated_at" },
          ],
        },
      ],
    },

    // Input Schema - condition depends on search_by field
    input_schema: {
      fields: async (context: AppContext) => {
        const searchBy: any = context.payload.config_fields?.search_by;
        let conditionOptions: any = [];
        let label = "Search Value";

        // Define condition options based on the selected search_by field
        if (["id", "customer_id", "item_id", "item_price_id"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "in", value: "in" },
            { label: "not in", value: "not_in" },
          ];
        } else if (["activated_at", "created_at", "next_billing_at", "cancelled_at", "updated_at"].includes(searchBy)) {
          conditionOptions = [
            { label: "after", value: "after" },
            { label: "before", value: "before" },
            { label: "on", value: "on" },
            { label: "between", value: "between" },
          ];
        }

        // Dynamically adjust the label based on searchBy
        label = searchBy ? `Enter ${searchBy}` : "Search Value";

        return [
          {
            name: "condition",
            label: "Condition",
            type: "string",
            control_type: "select",
            optional: false,
            pick_list: conditionOptions,
          },
          {
            name: "search_value",
            label: label,
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // Output Schema (fetch sample data)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }

        const data = deepMergeAll(result.data.list);
        return GenerateSchema({
          subscriptions: [
            {
              ...data.subscription,
              card: data.card,
              customer: data.customer,
            },
          ],
          dataFound: true,
        });
      },
    },

    // Execute function: Calls Chargebee API to list subscriptions based on the filter
    execute: async (context: AppContext) => {
      try {
        const { search_by } = context.payload.config_fields || {};
        const { condition, search_value }: any = context.payload.data || {};

        // 🧱 Validate input
        if (!search_by || !condition || !search_value) {
          return {
            statusCode: 400,
            data: { error: "Search field, condition, and value are required." },
          };
        }

        let allSubscriptions: any[] = []; // To store all subscriptions from multiple pages
        let nextOffset: string | undefined = undefined; // To store the next offset for pagination

        // 🌐 Pagination loop: Fetch subscriptions page by page
        do {
          const queryParams = new URLSearchParams();
          queryParams.append(`${search_by}[${condition}]`, search_value);

          if (nextOffset) {
            queryParams.append("offset", nextOffset); // Add offset if it's available
          }
          const queryString = queryParams.toString();
          // Fetch the subscription list using the query string
          const result: any = await makeChargebeeRequest(context, "GET", `subscriptions?${queryString}`);

          // Handle API-level errors
          if (result.data?.error) {
            if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
              return {
                statusCode: 200,
                data: { dataFound: false },
              };
            }
            return result;
          }
          if (result.data.list.length === 0) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }
          // 🧱 Handle empty or unexpected responses
          if (!result.data || !result?.data?.list) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          // ✅ Success — Add the current page's subscriptions to the list
          allSubscriptions = [
            ...allSubscriptions,
            ...result.data.list.map((item: any) => {
              const subscription = item.subscription;
              if (item.card) {
                subscription.card = item.card; // Add card data to the subscription
              }
              if (item.customer) {
                subscription.customer = item.customer; // Add customer data to the subscription
              }
              return subscription;
            }),
          ];
          // Check if there is a next_offset for pagination
          nextOffset = result.data.next_offset || undefined;
        } while (nextOffset); // Continue fetching while there is a next_offset

        // Return all the subscriptions
        return {
          statusCode: 200,
          data: {
            subscriptions: allSubscriptions,
            dataFound: true,
          },
        };
      } catch (err: any) {
        // Catch unexpected errors during execution and pass to a generic error handler
        return handleActionError(err, context, "Search Subscriptions");
      }
    },
  }, //done
  search_coupons: {
    id: "search_coupons",
    name: "Search Coupons",
    title: "Search Coupons",
    subtitle: "Retrieve a list of coupons based on search criteria.",
    description: "Fetches a list of coupons from Chargebee based on dynamic search filters.",
    display_priority: 3,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    // Config fields - dropdown to choose the search field
    config_fields: {
      fields: async () => [
        {
          name: "search_by",
          label: "Search By",
          type: "string",
          control_type: "select",
          optional: false,
          pick_list: [
            { label: "Coupon ID", value: "id" },
            { label: "Coupon Name", value: "name" },

            { label: "Created At", value: "created_at" },
            { label: "Updated At", value: "updated_at" },
          ],
        },
      ],
    },

    // Input Schema - condition depends on search_by field
    input_schema: {
      fields: async (context: AppContext) => {
        const searchBy: any = context.payload.config_fields?.search_by;
        let conditionOptions: any = [];
        let label = "Search Value";

        // Define condition options based on the selected search_by field
        if (["id", "name"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },
            { label: "in", value: "in" },
            { label: "not in", value: "not_in" },
          ];
        } else if (["created_at", "updated_at"].includes(searchBy)) {
          conditionOptions = [
            { label: "after", value: "after" },
            { label: "before", value: "before" },
            { label: "on", value: "on" },
            { label: "between", value: "between" },
          ];
        }

        // Dynamically adjust the label based on searchBy
        label = searchBy ? `Enter ${searchBy}` : "Search Value";

        return [
          {
            name: "condition",
            label: "Condition",
            type: "string",
            control_type: "select",
            optional: false,
            pick_list: conditionOptions,
          },
          {
            name: "search_value",
            label: label,
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // Output Schema (fetch sample data)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "coupons");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: coupons`);
        }

        const data = deepMergeAll(result.data.list);
        return GenerateSchema({
          coupons: [{ ...data.coupon }],
          dataFound: true,
        });
      },
    },

    // Execute function: Calls Chargebee API to list coupons based on the filter
    execute: async (context: AppContext) => {
      try {
        const { search_by } = context.payload.config_fields || {};
        const { condition, search_value }: any = context.payload.data || {};

        // 🧱 Validate input
        if (!search_by || !condition || !search_value) {
          return {
            statusCode: 400,
            data: { error: "Search field, condition, and value are required." },
          };
        }

        let allCoupons: any[] = [];
        let nextOffset: string | undefined = undefined;

        // 🌐 Pagination loop
        do {
          const queryParams = new URLSearchParams();
          queryParams.append(`${search_by}[${condition}]`, search_value);

          if (nextOffset) {
            queryParams.append("offset", nextOffset);
          }

          const queryString = queryParams.toString();

          const result: any = await makeChargebeeRequest(context, "GET", `coupons?${queryString}`);

          // 🛑 Handle API-level errors
          if (result.data?.error) {
            if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
              return {
                statusCode: 200,
                data: { dataFound: false },
              };
            }
            return result;
          }

          // 🧱 Handle unexpected responses FIRST
          if (!result.data || !result.data.list) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          if (result.data.list.length === 0) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          // ✅ Merge coupon objects
          allCoupons = [
            ...allCoupons,
            ...result.data.list.map((item: any) => {
              const coupon = item.coupon;

              // Optional: attach discount_type (matches output_schema logic)
              if (item.discount_type) {
                coupon.discount_type = item.discount_type;
              }

              return coupon;
            }),
          ];

          nextOffset = result.data.next_offset || undefined;
        } while (nextOffset);

        return {
          statusCode: 200,
          data: {
            coupons: allCoupons,
            dataFound: true,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Search Coupons");
      }
    },
  }, //done
  search_items: {
    id: "search_items",
    name: "Search Items",
    title: "Search Items",
    subtitle: "Retrieve a list of items based on search criteria.",
    description: "Fetches a list of items from Chargebee based on dynamic search filters.",
    display_priority: 4,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    // Config fields - dropdown to choose the search field
    config_fields: {
      fields: async () => [
        {
          name: "search_by",
          label: "Search By",
          type: "string",
          control_type: "select",
          optional: false,
          pick_list: [
            { label: "Item ID", value: "id" },
            { label: "Item Family ID", value: "item_family_id" },
            { label: "Item Name", value: "name" },
            { label: "Updated At", value: "updated_at" },
          ],
        },
      ],
    },

    // Input Schema - condition depends on search_by field
    input_schema: {
      fields: async (context: AppContext) => {
        const searchBy: any = context.payload.config_fields?.search_by;
        let conditionOptions: any = [];
        let label = "Search Value";

        // Define condition options based on the selected search_by field
        if (["id", "item_family_id"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },
            { label: "in", value: "in" },
            { label: "not in", value: "not_in" },
          ];
        } else if ([, "updated_at"].includes(searchBy)) {
          conditionOptions = [
            { label: "after", value: "after" },
            { label: "before", value: "before" },
            { label: "on", value: "on" },
            { label: "between", value: "between" },
          ];
        } else if (["name"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },
          ];
        }

        // Dynamically adjust the label based on searchBy
        label = searchBy ? `Enter ${searchBy}` : "Search Value";

        return [
          {
            name: "condition",
            label: "Condition",
            type: "string",
            control_type: "select",
            optional: false,
            pick_list: conditionOptions,
          },
          {
            name: "search_value",
            label: label,
            type: "string",
            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "items");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: items`);
        }

        const data = deepMergeAll(result.data.list);
        return GenerateSchema({ items: [{ ...data.item }], dataFound: true });
      },
    },

    // Execute function: Calls Chargebee API to list items based on the filter
    execute: async (context: AppContext) => {
      try {
        const { search_by } = context.payload.config_fields || {};
        const { condition, search_value }: any = context.payload.data || {};

        // 🧱 Validate input
        if (!search_by || !condition || !search_value) {
          return {
            statusCode: 400,
            data: { error: "Search field, condition, and value are required." },
          };
        }

        let allItems: any[] = []; // To store all items from multiple pages
        let nextOffset: string | undefined = undefined; // To store the next offset for pagination

        // 🌐 Pagination loop: Fetch items page by page
        do {
          const queryParams = new URLSearchParams();
          queryParams.append(`${search_by}[${condition}]`, search_value);

          if (nextOffset) {
            queryParams.append("offset", nextOffset); // Add offset if it's available
          }

          const queryString = queryParams.toString();

          // Fetch the item list using the query string
          const result: any = await makeChargebeeRequest(context, "GET", `items?${queryString}`);

          // Handle API-level errors
          if (result.data?.error) {
            if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
              return {
                statusCode: 200,
                data: { dataFound: false },
              };
            }
            return result;
          }
          if (result.data.list.length === 0) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          // 🧱 Handle empty or unexpected responses
          if (!result.data || !result.data.list) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          // ✅ Success — Add the current page's items to the list
          allItems = [
            ...allItems,
            ...result.data.list.map((item: any) => {
              const itemDetails = item.item;
              if (itemDetails) {
                itemDetails.created_at = item.created_at;
                itemDetails.updated_at = item.updated_at;
              }
              return itemDetails;
            }),
          ];

          // Check if there is a next_offset for pagination
          nextOffset = result.data.next_offset || undefined;
        } while (nextOffset); // Continue fetching while there is a next_offset

        // Return all the items
        return {
          statusCode: 200,
          data: {
            items: allItems,
            dataFound: true,
          },
        };
      } catch (err: any) {
        // Catch unexpected errors during execution and pass to a generic error handler
        return handleActionError(err, context, "Search Items");
      }
    },
  }, //done
  delete_customer: {
    id: "delete_customer",
    name: "Delete Customer",
    title: "Delete Customer",
    subtitle: "Delete a customer using their Customer ID.",
    description: "Deletes a specific customer based on their Customer ID from Chargebee.",
    display_priority: 1,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // Input Schema
    input_schema: {
      fields: async () => [
        {
          name: "customerId",
          label: "Customer ID",
          type: "string",
          optional: false,
          hint: "Unique Chargebee customer ID (example: cus_1234abcd)",
        },
      ],
    },

    // Output Schema (fetch sample data)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "customers");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: customers`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema(data);
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { customerId } = context.payload.data || {};
        if (!customerId) {
          return {
            statusCode: 400,
            data: { error: "Customer ID is a required field." },
          };
        }
        const result: any = await makeChargebeeRequest(context, "POST", `customers/${customerId}/delete`);
        if (result.data?.error) {
          return result;
        }
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Get Customer Details by ID");
      }
    },
  }, //done
  delete_subscription: {
    id: "delete_subscription",
    name: "Delete Subscription",
    title: "Delete Subscription",
    subtitle: "Delete a subscription using its Subscription ID.",
    description: "Deletes a specific subscription based on its Subscription ID from Chargebee.",
    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // Input Schema
    input_schema: {
      fields: async () => [
        {
          name: "subscriptionId",
          label: "Subscription ID",
          type: "string",
          optional: false,
          hint: "Unique Chargebee subscription ID (example: sub_1234abcd)",
        },
      ],
    },

    // Output Schema (fetch sample data)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema(data);
      },
    },

    // Execute function: Calls Chargebee API to delete the subscription
    execute: async (context: AppContext) => {
      try {
        const { subscriptionId } = context.payload.data || {};
        if (!subscriptionId) {
          return {
            statusCode: 400,
            data: { error: "Subscription ID is a required field." },
          };
        }

        const result: any = await makeChargebeeRequest(context, "POST", `subscriptions/${subscriptionId}/delete`);

        if (result.data?.error) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Delete Subscription");
      }
    },
  }, //doner
  delete_item: {
    id: "delete_item",
    name: "Delete Item",
    title: "Delete item",
    subtitle: "Delete a plan using its Plan ID.",
    description: "Deletes a specific plan based on its Plan ID from Chargebee.",
    display_priority: 3,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // Input Schema
    input_schema: {
      fields: async () => [
        {
          name: "id",
          label: "Item ID",
          type: "string",
          optional: false,
          hint: "Unique Chargebee plan ID (example: plan_1234abcd)",
        },
      ],
    },

    // Output Schema (fetch sample data)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "items");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: items`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema(data.item);
      },
    },

    // Execute function: Calls Chargebee API to delete the plan
    execute: async (context: AppContext) => {
      try {
        const { id } = context.payload.data || {};
        if (!id) {
          return {
            statusCode: 400,
            data: { error: "Item ID is a required field." },
          };
        }

        const result: any = await makeChargebeeRequest(context, "POST", `items/${id}/delete`);

        if (result.data?.error) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            ...result.data.item,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Delete item");
      }
    },
  }, //done
  pause_subscription: {
    id: "pause_subscription",
    name: "Pause Subscription",
    title: "Pause Subscription",
    subtitle: "Pause a subscription using its Subscription ID.",
    description: "Pauses a specific subscription based on its Subscription ID from Chargebee.",
    display_priority: 3,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false, // No config fields as per your request

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    // Input Schema
    input_schema: {
      fields: async (context: AppContext) => {
        const pauseOption: any = context.payload.data?.pause_option;
        let label = "Search Value";

        return [
          {
            name: "subscriptionId",
            label: "Subscription ID",
            type: "string",
            optional: false,
            hint: "Unique Chargebee subscription ID (example: sub_1234abcd)",
          },
          {
            name: "pause_option",
            label: "Pause Option",
            type: "string",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "Pause Immediately", value: "immediately" },
              { label: "Pause at End of Term", value: "end_of_term" },
              { label: "Pause on Specific Date", value: "specific_date" },
              {
                label: "Pause and Skip Billing Cycles",
                value: "billing_cycles",
              },
            ],
          },
          {
            name: "pause_date",
            label: "Pause Date",
            type: "string",
            control_type: "datetime",
            optional: true,
            hint: "Applicable when 'Pause on Specific Date' option is selected. Note: timestamp(UTC) in seconds",
          },
          {
            name: "unbilled_charges_handling",
            label: "Unbilled Charges Handling",
            type: "string",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "Retain as Unbilled", value: "no_action" },
              { label: "Invoice Charges", value: "invoice" },
            ],
            hint: "Applicable when 'Pause Immediately' option is selected.",
          },
          {
            name: "invoice_dunning_handling",
            label: "Invoice Dunning Handling",
            type: "string",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "Continue Dunning", value: "continue" },
              { label: "Stop Dunning", value: "stop" },
            ],
            hint: "Applicable when 'Pause Immediately' option is selected.",
          },
          {
            name: "skip_billing_cycles",
            label: "Skip Billing Cycles",
            type: "number",
            optional: true,
            hint: "Applicable when 'Pause and Skip Billing Cycles' option is selected.",
          },
          {
            name: "resume_date",
            label: "Resume Date",
            type: "string",
            control_type: "datetime",
            optional: true,
            hint: "Date and time when the subscription will resume after being paused. Note:timestamp(UTC) in seconds",
          },
        ];
      },
    },

    // Output Schema
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }
        const data = deepMergeAll(result.data.list);
        return GenerateSchema(data);
      },
    },

    // Execute function: Calls Chargebee API to pause the subscription
    execute: async (context: AppContext) => {
      try {
        const {
          subscriptionId,
          pause_option,
          pause_date,
          unbilled_charges_handling,
          invoice_dunning_handling,
          skip_billing_cycles,
          resume_date,
        } = context.payload.data;

        if (!subscriptionId || !pause_option) {
          return {
            statusCode: 400,
            data: { error: "Subscription ID and Pause Option are required." },
          };
        }

        // Prepare the request body based on the input parameters
        const body: any = {
          pause_option,
        };

        if (pause_option === "specific_date" && pause_date) {
          body.pause_date = pause_date;
        }

        if (pause_option === "immediately") {
          if (unbilled_charges_handling) {
            body.unbilled_charges_handling = unbilled_charges_handling;
          }
          if (invoice_dunning_handling) {
            body.invoice_dunning_handling = invoice_dunning_handling;
          }
        }

        if (pause_option === "billing_cycles" && skip_billing_cycles) {
          body.skip_billing_cycles = skip_billing_cycles;
        }

        if (resume_date) {
          body.resume_date = resume_date;
        }

        // Make the API call to pause the subscription
        const result: any = await makeChargebeeRequest(context, "POST", `subscriptions/${subscriptionId}/pause`, body);

        if (result.data?.error) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: { ...result.data },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Pause Subscription");
      }
    },
  }, //done
  resume_subscription: {
    id: "resume_subscription",
    name: "Resume Subscription",
    title: "Resume Subscription",
    subtitle: "Resume a paused subscription using its Subscription ID.",
    description: "Resumes a specific paused subscription based on its Subscription ID from Chargebee.",
    display_priority: 4,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false, // No config fields as per your request

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    // Input Schema
    input_schema: {
      fields: async (context: AppContext) => {
        const resumeOption: any = context.payload.data?.resume_option;
        let label = "Search Value";

        return [
          {
            name: "subscriptionId",
            label: "Subscription ID",
            type: "string",
            optional: false,
            hint: "Unique Chargebee subscription ID (example: sub_1234abcd)",
          },
          {
            name: "resume_option",
            label: "Resume Option",
            type: "string",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "Resume Immediately", value: "immediately" },
              { label: "Resume on Specific Date", value: "specific_date" },
            ],
          },
          {
            name: "resume_date",
            label: "Resume Date",
            type: "string",
            control_type: "datetime",
            optional: true,
            hint: "Applicable when 'Resume on Specific Date' option is selected.Note:timestamp(UTC) in seconds",
          },
          {
            name: "charges_handling",
            label: "Charges Handling",
            type: "string",
            control_type: "select",
            optional: true,

            pick_list: [
              { label: "Invoice Immediately", value: "invoice_immediately" },
              {
                label: "Add to Unbilled Charges",
                value: "add_to_unbilled_charges",
              },
            ],
            hint: "Applicable when 'Resume Immediately' option is selected.",
          },
          {
            name: "unpaid_invoices_handling",
            label: "Unpaid Invoices Handling",
            type: "string",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "Retain as Unpaid", value: "no_action" },
              {
                label: "Collect Payment",
                value: "schedule_payment_collection",
              },
            ],
            hint: "Applicable when 'Resume Immediately' option is selected.",
          },
          {
            name: "payment_initiator",
            label: "Payment Initiator",
            type: "string",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "Customer", value: "customer" },
              { label: "Merchant", value: "merchant" },
            ],
          },
        ];
      },
    },

    // Output Schema
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }
        const data = deepMergeAll(result.data.list);
        return GenerateSchema(data);
      },
    },

    // Execute function: Calls Chargebee API to resume the subscription
    execute: async (context: AppContext) => {
      try {
        const {
          subscriptionId,
          resume_option,
          resume_date,
          charges_handling,
          unpaid_invoices_handling,
          payment_initiator,
        } = context.payload.data;

        if (!subscriptionId || !resume_option) {
          return {
            statusCode: 400,
            data: { error: "Subscription ID and Resume Option are required." },
          };
        }

        // Prepare the request body based on the input parameters
        const body: any = {
          resume_option,
        };

        if (resume_option === "specific_date" && resume_date) {
          body.resume_date = resume_date;
        }

        if (resume_option === "immediately") {
          if (charges_handling) {
            body.charges_handling = charges_handling;
          }
          if (unpaid_invoices_handling) {
            body.unpaid_invoices_handling = unpaid_invoices_handling;
          }
        }

        if (payment_initiator) {
          body.payment_initiator = payment_initiator;
        }

        // Make the API call to resume the subscription
        const result: any = await makeChargebeeRequest(context, "POST", `subscriptions/${subscriptionId}/resume`, body);

        if (result.data?.error) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: { ...result.data },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Resume Subscription");
      }
    },
  }, //done
  create_customer: {
    id: "create_customer",
    name: "Create Customer",
    title: "Create a Customer",
    subtitle: "Create a new customer in Chargebee.",
    description:
      "Creates a new customer in Chargebee with all necessary fields including optional tax, payment method, and billing address details.",
    display_priority: 1,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // Input Schema (fields based on Chargebee API docs)
    input_schema: {
      fields: async (): Promise<any> => {
        const chargebeePayload = {
          id: "cust_12345", // Customer ID
          first_name: "John", // First Name
          last_name: "Doe", // Last Name
          email: "john.doe@example.com", // Email
          phone: "1234567890", // Phone
          company: "Example Corp", // Company
          preferred_currency_code: "USD", // Preferred Currency Code
          auto_collection: "on", // Auto Collection (on/off)
          net_term_days: 30, // Net Term Days
          allow_direct_debit: true, // Allow Direct Debit (true/false)
          vat_number: "US123456789", // VAT Number
          vat_number_prefix: "US", // VAT Number Prefix
          entity_identifier_scheme: "Peppol BIS", // Entity Identifier Scheme
          entity_identifier_standard: "iso6523-actorid-upis", // Entity Identifier Standard
          registered_for_gst: true, // Registered for GST (true/false)
          is_einvoice_enabled: true, // Is E-invoicing Enabled (true/false)
          einvoicing_method: "automatic", // E-invoicing Method (automatic/manual)
          taxability: "taxable", // Taxability (taxable/exempt)
          exemption_details: '{"country": "US", "state": "NY"}', // Exemption Details (JSON format)
          customer_type: "business", // Customer Type (business/residential/senior_citizen/industrial)
          client_profile_id: "cp_67890", // Client Profile ID
          taxjar_exemption_category: "wholesale", // Taxjar Exemption Category
          business_customer_without_vat_number: false, // Business Customer without VAT Number (true/false)
          locale: "en_US", // Locale
          entity_code: "A", // Entity Code
          exempt_number: "EX123456", // Exempt Number
          meta_data: '{"additional_info": "Some extra data"}', // Meta Data (JSON object)
          offline_payment_method: "bank_transfer", // Offline Payment Method
          auto_close_invoices: true, // Auto Close Invoices (true/false)
          consolidated_invoicing: true, // Consolidated Invoicing (true/false)
          token_id: "token_12345", // Token ID
          business_entity_id: "be_67890", // Business Entity ID
          invoice_notes: "Please pay within 30 days", // Invoice Notes

          // Payment method details
          payment_method: {
            type: "card", // Payment Method Type (card/paypal_express_checkout/amazon_payments/etc.)
            gateway_account_id: "gw_12345", // Gateway Account ID
            reference_id: "ref_12345", // Reference ID (e.g., Amazon billing agreement ID)
            tmp_token: "temp_token_12345", // Temporary Token
            issuing_country: "US", // Issuing Country
            additional_information: '{"card_type": "Visa"}', // Additional Information (JSON)
          },

          // Card information (if provided)
          card: {
            gateway_account_id: "gw_card_12345", // Card Gateway Account ID
            first_name: "John", // Cardholder First Name
            last_name: "Doe", // Cardholder Last Name
            number: "4111111111111111", // Card Number
            expiry_month: 12, // Expiry Month
            expiry_year: 2024, // Expiry Year
            cvv: "123", // Card CVV
            preferred_scheme: "visa", // Preferred Card Scheme (visa/mastercard/etc.)
            billing_addr1: "123 Main St", // Billing Address Line 1
            billing_addr2: "Apt 4B", // Billing Address Line 2
            billing_city: "New York", // Billing City
            billing_state_code: "NY", // Billing State Code
            billing_state: "New York", // Billing State
            billing_zip: "10001", // Billing Zip
            billing_country: "US", // Billing Country
            additional_information: '{"card_issuer": "Bank of America"}', // Additional Information (JSON)
          },

          // Bank Account information (if provided)
          bank_account: {
            gateway_account_id: "gw_bank_12345", // Bank Gateway Account ID
            iban: "US1234567890", // IBAN
            first_name: "John", // Bank Account Holder First Name
            last_name: "Doe", // Bank Account Holder Last Name
            company: "Example Corp", // Bank Account Holder Company
            email: "john.doe@bank.com", // Bank Account Holder Email
            phone: "9876543210", // Bank Account Holder Phone
            bank_name: "Bank of America", // Bank Name
            account_number: "1234567890123456", // Bank Account Number
            routing_number: "987654321", // Bank Routing Number
            bank_code: "BOA123", // Bank Code
            account_type: "checking", // Bank Account Type (checking/savings)
            account_holder_type: "individual", // Account Holder Type (individual/company)
            echeck_type: "web", // E-check Type (web/ppd/ccd)
            issuing_country: "US", // Issuing Country
            swedish_identity_number: "SE123456789", // Swedish Identity Number
            billing_address: '{"line1": "123 Main St", "city": "New York"}', // Billing Address (JSON format)
          },

          // Payment Intent information (if provided)
          payment_intent: {
            id: "pi_12345", // Payment Intent ID
            gateway_account_id: "gw_pi_12345", // Payment Intent Gateway Account ID
            gw_token: "gw_token_12345", // Payment Intent Gateway Token
            payment_method_type: "card", // Payment Method Type
            reference_id: "pi_ref_12345", // Payment Intent Reference ID
            additional_information: '{"payment_status": "pending"}', // Payment Intent Additional Information (JSON)
          },

          // Entity Identifiers
          entity_identifiers: [
            {
              id: "eid_12345", // Entity Identifier ID
              schema: "Peppol BIS", // Entity Identifier Scheme
              value: "10101010-STO-10", // Entity Identifier Value
              standard: "iso6523-actorid-upis", // Entity Identifier Standard
            },
          ],

          // Tax Providers Fields
          tax_providers_fields: [
            {
              provider_name: "TaxJar", // Tax Provider Name
              field_id: "field_12345", // Tax Field ID
              field_value: "wholesale", // Tax Field Value
            },
          ],

          // Billing address
          billing_address: {
            first_name: "John", // Billing First Name
            last_name: "Doe", // Billing Last Name
            email: "john.doe@billing.com", // Billing Email
            company: "Example Corp", // Billing Company
            phone: "1234567890", // Billing Phone
            line1: "123 Main St", // Billing Address Line 1
            line2: "Apt 4B", // Billing Address Line 2
            line3: "Floor 2", // Billing Address Line 3
            city: "New York", // Billing City
            state_code: "NY", // Billing State Code
            state: "New York", // Billing State
            zip: "10001", // Billing Zip
            country: "US", // Billing Country
            validation_status: "valid", // Billing Address Validation Status
          },
        };
        {
          const options: any = {
            einvoicing_method: [
              { label: "Automatic", value: "automatic" },
              { label: "Manual", value: "manual" }, //site_default
              { label: "Site Default", value: "site_default" },
            ],
            auto_collection: [
              { label: "on", value: "on" },
              { label: "off", value: "off" },
            ],
            taxability: [
              { label: "taxable", value: "taxable" },
              { label: "exempt", value: "exempt" },
            ],
            customer_type: [
              { label: "residential", value: "residential" },
              { label: "business", value: "business" },
              { label: "senior_citizen", value: "senior_citizen" },
              { label: "industrial", value: "industrial" },
            ],

            taxjar_exemption_category: [
              { label: "wholesale", value: "wholesale" },
              { label: "government", value: "government" },
              { label: "other", value: "other" },
            ],

            entity_code: [
              { label: "Federal government", value: "a" },
              { label: "State  government", value: "b" },
              { label: "Tribe/Status Indian/Indian Band", value: "c" },
              { label: "Foreign diplomat", value: "d" },
              { label: "Charitable or benevolent organization", value: "e" },
              { label: "Religious organization", value: "f" },
              { label: "Resale", value: "g" },
              { label: "Commercial agricultural production", value: "h" },
              { label: "Industrial production/manufacturer", value: "i" },
              { label: "Direct pay permit", value: "j" },
              { label: "Direct mail", value: "k" },
              { label: "Other or custom", value: "l" },
              { label: "Educational organization", value: "m" },
              { label: "Local government", value: "n" },
              { label: "Commercial aquaculture", value: "p" },
              { label: "Commercial Fishery", value: "q" },
              { label: "Non-resident", value: "r" },
              {
                label: "US Medical Device Excise Tax with exempt sales tax",
                value: "med1",
              },
              {
                label: "US Medical Device Excise Tax with taxable sales tax",
                value: "med2",
              },
            ],
            offline_payment_method: [
              { label: "No Preference", value: "no_preference" },
              { label: "Cash", value: "cash" },
              { label: "Check", value: "check" },

              { label: "Bank Transfer", value: "bank_transfer" },
              { label: "Ach Credit", value: "ach_credit" },

              { label: "Sepa Credit", value: "sepa_credit" },
              { label: "Boleto", value: "boleto" },

              {
                label: "US Automated Bank Transfer",
                value: "us_automated_bank_transfer",
              },
              {
                label: "EU Automated Bank Transfer",
                value: "eu_automated_bank_transfer",
              },
              {
                label: "UK Automated Bank Transfer",
                value: "uk_automated_bank_transfer",
              },

              {
                label: "JP Automated Bank Transfer",
                value: "jp_automated_bank_transfer",
              },
              {
                label: "MX Automated Bank Transfer",
                value: "mx_automated_bank_transfer",
              },
              { label: "Custom", value: "custom" },
            ],
            "card:preferred_scheme": [
              { label: "mastercard", value: "mastercard" },
              { label: "cartes_bancaires", value: "cartes_bancaires" },

              { label: "visa", value: "visa" },
            ],
            "bank_account:account_type": [
              { label: "checking", value: "checking" },
              { label: "savings", value: "savings" },
              { label: "business_checking", value: "business_checking" },
              { label: "current", value: "current" },
            ],
            "bank_account:account_holder_type": [
              { label: "individual", value: "individual" },
              { label: "company", value: "company" },
            ],
            "bank_account:echeck_type": [
              { label: "web", value: "web" },
              { label: "ppd", value: "ppd" },
              { label: "ccd", value: "ccd" },
            ],
            "payment_method:type": [
              { label: "card", value: "card" },
              {
                label: "paypal_express_checkout",
                value: "paypal_express_checkout",
              },
              { label: "amazon_payments", value: "amazon_payments" },
              { label: "direct_debit", value: "direct_debit" },
              { label: "generic", value: "generic" },
              { label: "alipay", value: "alipay" },
              { label: "unionpay", value: "unionpay" },
              { label: "apple_pay", value: "apple_pay" },
              { label: "wechat_pay", value: "wechat_pay" },
              { label: "ideal", value: "ideal" },
              { label: "google_pay", value: "google_pay" },
              { label: "sofort", value: "sofort" },
              { label: "bancontact", value: "bancontact" },
              { label: "giropay", value: "giropay" },
              { label: "dotpay", value: "dotpay" },
              { label: "upi", value: "upi" },
              { label: "netbanking_emandates", value: "netbanking_emandates" },
              { label: "venmo", value: "venmo" },
              { label: "pay_to", value: "pay_to" },
              { label: "faster_payments", value: "faster_payments" },
              {
                label: "sepa_instant_transfer",
                value: "sepa_instant_transfer",
              },
              {
                label: "automated_bank_transfer",
                value: "automated_bank_transfer",
              },
              { label: "klarna_pay_now", value: "klarna_pay_now" },
              {
                label: "online_banking_poland",
                value: "online_banking_poland",
              },
              {
                label: "payconiq_by_bancontact",
                value: "payconiq_by_bancontact",
              },
              {
                label: "electronic_payment_standard",
                value: "electronic_payment_standard",
              },
              { label: "kbc_payment_button", value: "kbc_payment_button" },
              { label: "pay_by_bank", value: "pay_by_bank" },
              { label: "trustly", value: "trustly" },
              { label: "stablecoin", value: "stablecoin" },
            ],
            "payment_intent:payment_method_type": [
              { label: "card", value: "card" },
              { label: "ideal", value: "ideal" },
              { label: "sofort", value: "sofort" },
              { label: "bancontact", value: "bancontact" },
              { label: "google_pay", value: "google_pay" },
              { label: "dotpay", value: "dotpay" },
              { label: "giropay", value: "giropay" },
              { label: "apple_pay", value: "apple_pay" },
              { label: "upi", value: "upi" },
              { label: "netbanking_emandates", value: "netbanking_emandates" },
              {
                label: "paypal_express_checkout",
                value: "paypal_express_checkout",
              },
              { label: "direct_debit", value: "direct_debit" },
              { label: "boleto", value: "boleto" },
              { label: "venmo", value: "venmo" },
              { label: "amazon_payments", value: "amazon_payments" },
              { label: "pay_to", value: "pay_to" },
              { label: "faster_payments", value: "faster_payments" },
              {
                label: "sepa_instant_transfer",
                value: "sepa_instant_transfer",
              },
              { label: "klarna_pay_now", value: "klarna_pay_now" },
              {
                label: "online_banking_poland",
                value: "online_banking_poland",
              },
              {
                label: "payconiq_by_bancontact",
                value: "payconiq_by_bancontact",
              },
              {
                label: "electronic_payment_standard",
                value: "electronic_payment_standard",
              },
              { label: "kbc_payment_button", value: "kbc_payment_button" },
              { label: "pay_by_bank", value: "pay_by_bank" },
              { label: "trustly", value: "trustly" },
              { label: "stablecoin", value: "stablecoin" },
            ],
            "billing_address:validation_status": [
              { label: "not_validated", value: "not_validated" },
              { label: "valid", value: "valid" },
              { label: "partially_valid", value: "partially_valid" },
              { label: "invalid", value: "invalid" },
            ],
          };
          const hint = {
            preferred_currency_code: "The currency code (in ISO 4217 format)",

            "card:billing_state_code": "The ISO 3166-2 state/province code without the country prefix.",
            "card:billing_country": "Must be one of ISO 3166 alpha-2 country code .",
            "bank_account:issuing_country": "Must be one of ISO 3166 alpha-2 country code .",

            "card:additional_information": "JSON Object Format",
            "bank_account:billing_address": "JSON Object Format",
            "payment_method:additional_information": "JSON Object Format",
            "payment_intent:additional_information": "JSON Object Format",
            "billing_address:state_code": "The ISO 3166-2 state/province code without the country prefix.",
            "billing_address:country": "Must be one of ISO 3166 alpha-2 country code .",

            "payment_method:issuing_country": "Must be one of ISO 3166 alpha-2 country code .",

            metadata: "JSON Object Format",
          };
          const flattened = flattenAndReplace(chargebeePayload);
          let schema = GenerateSchema(flattened, [], options, { id: "ID" }, hint);
          return schema;
        }
      },
    },

    // Output Schema (Sample data returned after customer creation)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "customers");
        if (result.data?.error) {
          return result;
        }
        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: customers`);
        }

        // Create a structured response schema
        const customerData = deepMergeAll(result.data.list);

        return GenerateSchema({
          ...customerData,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const customerData: any = context.payload.data || {};

        const unflatten = unflattenObject(customerData);
        let cleanedPayload = removeEmpty(unflatten);

        //     const urlEncodedData = new URLSearchParams();
        // for (const [key, value] of Object.entries(cleanedPayload)as [string, any][]) {
        //     urlEncodedData.append(key, value);
        // }
        //       const form = new FormData();

        //       // Append everything dynamically
        //       for (const [key, value] of Object.entries(cleanedPayload) as [string, any][]) {
        //         appendFormData(form, key, value);
        //       }

        // // Flatten and clean the payload

        //       cleanedPayload = form

        const result = await makeChargebeeRequest(
          context,
          "POST",

          `customers`,
          cleanedPayload,
          {
            arrayObjectFields: ["tax_providers_fields", "entity_identifiers"],
            objectFields: ["card", "bank_account", "payment_method", "payment_intent", "billing_address"],
          }
        );

        // Handle the result from Chargebee API
        if (result.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error, status: result.statusCode },
          };
        }

        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
          },
        };
      } catch (err: any) {
        // Catch unexpected errors during execution and pass to a generic error handler
        return handleActionError(err, context, "Create Customer");
      }
    },
  }, //done
  create_item: {
    id: "create_item",
    name: "Create Item",
    title: "Create Item",
    subtitle: "Create a new customer in Chargebee.",
    description:
      "Creates a new customer in Chargebee with all necessary fields including optional tax, payment method, and billing address details.",
    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },
    // Input Schema (fields based on Chargebee API docs)
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const chargebeePayload = {
          /*
        Core Item Details
        */
          id: "item_001", //required
          name: "Pro Plan", //required
          type: "plan", //required
          description: "Primary subscription plan",
          item_family_id: "default",
          is_giftable: true,
          is_shippable: false,
          external_name: "Pro",
          enabled_in_portal: true,
          redirect_url: "https://example.com/thank-you",
          enabled_for_checkout: true,
          item_applicability: "all",
          applicable_items: "",
          unit: "license",
          gift_claim_redirect_url: "",
          included_in_mrr: true,
          metered: false,
          usage_calculation: "sum_of_usages",
          is_percentage_pricing: false,
          metadata: "{}",
          business_entity_id: "",

          /*
        Bundle Configuration
        */
          bundle_configuration: {
            type: "fixed",
          },

          /*
        Bundle Items
        */
          bundle_items_to_add: [
            {
              item_id: "addon_support",
              item_type: "addon",
              quantity: 1,
              price_allocation: 100,
            },
          ],
        };

        const item_family = await getAllItemFamilies(context);

        const options: any = {
          type: [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],

          item_applicability: [
            { label: "All Items", value: "all" },
            { label: "Restricted Items", value: "restricted" },
          ],

          usage_calculation: [
            { label: "Sum Of Usages", value: "sum_of_usages" },
            { label: "Last Usage", value: "last_usage" },
            { label: "Max Usage", value: "max_usage" },
          ],

          item_family_id: item_family,

          "bundle_configuration:type": [{ label: "Fixed Bundle", value: "fixed" }],

          "bundle_items_to_add:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
        };

        const required = ["name", "type", "item_family_id", "id"];

        const flattened = flattenAndReplace(chargebeePayload);
        const hint = {
          id: "The identifier for the item. Must be unique and is immutable once set.",
          name: "A unique display name for the item. Must be unique.",
          metadata: "JSON Object Format",
        };
        return GenerateSchema(flattened, required, options, { id: "Item ID" }, hint);
      },
    },
    // Output Schema (Sample data returned after customer creation)
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "items");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`Create a Sample Items`);
        }

        // Create a structured response schema
        const data = deepMergeAll(result.data.list);
        return GenerateSchema({
          ...data.item,
        });
      },
    },
    execute: async (context: AppContext) => {
      try {
        const customerData: any = context.payload.data || {};

        const unflatten = unflattenObject(customerData);
        let cleanedPayload = removeEmpty(unflatten);

        //     const urlEncodedData = new URLSearchParams();
        // for (const [key, value] of Object.entries(cleanedPayload)as [string, any][]) {
        //     urlEncodedData.append(key, value);
        // }
        //       const form = new FormData();

        //       // Append everything dynamically
        //       for (const [key, value] of Object.entries(cleanedPayload) as [string, any][]) {
        //         appendFormData(form, key, value);
        //       }

        // // Flatten and clean the payload

        //       cleanedPayload = form

        const result: any = await makeChargebeeRequest(
          context,
          "POST",

          `items`,
          cleanedPayload,
          {
            arrayObjectFields: ["bundle_items_to_add"],
            objectFields: ["bundle_configuration"],
          }
        );

        if (result.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error, status: result.statusCode },
          };
        }

        return {
          statusCode: result.statusCode,
          data: {
            ...result.data.item,
          },
        };
      } catch (err: any) {
        // Catch unexpected errors during execution and pass to a generic error handler
        return handleActionError(err, context, "Create Customer");
      }
    },
  }, //done.
  update_item: {
    id: "update_item",
    name: "Update Item",
    title: "Update Item",
    subtitle: "Update an existing item in Chargebee.",
    description: "Updates an existing Chargebee item with new configuration, pricing, or bundle settings.",
    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const chargebeePayload = {
          /*
          REQUIRED (path param)
          */
          id: "item_001", //

          /*
          Core Item Details
          */
          name: "Updated Pro Plan",
          description: "Updated description",
          item_family_id: "default",
          is_shippable: false,
          external_name: "Pro Updated",
          enabled_in_portal: true,
          redirect_url: "",
          enabled_for_checkout: true,
          item_applicability: "all",
          applicable_items: "",
          unit: "license",
          included_in_mrr: true,
          gift_claim_redirect_url: "",
          status: "ss",
          is_percentage_pricing: false,
          metadata: "{}",

          /*
          Bundle Configuration
          */
          bundle_configuration: {
            type: "fixed",
          },

          /*
          Bundle Items
          */
          bundle_items_to_add: [
            {
              item_id: "addon_support",
              item_type: "addon",
              quantity: 2,
              price_allocation: 200,
            },
          ],
          bundle_items_to_update: [
            {
              item_id: "addon_support",
              item_type: "addon",
              quantity: 2,
              price_allocation: 200,
            },
          ],
          bundle_items_to_remove: [
            {
              item_id: "addon_support",
              item_type: "addon",
            },
          ],
        };

        const item_family = await getAllItemFamilies(context);

        const options: any = {
          type: [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],

          item_applicability: [
            { label: "All Items", value: "all" },
            { label: "Restricted Items", value: "restricted" },
          ],

          usage_calculation: [
            { label: "Sum Of Usages", value: "sum_of_usages" },
            { label: "Last Usage", value: "last_usage" },
            { label: "Max Usage", value: "max_usage" },
          ],
          status: [
            { label: "Active", value: "active" },
            { label: "Addon", value: "ar  chived" },
          ],
          item_family_id: item_family,

          "bundle_configuration:type": [{ label: "Fixed Bundle", value: "fixed" }],

          "bundle_items_to_add:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
          "bundle_items_to_update:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
          "bundle_items_to_remove:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
        };

        const required = ["id"]; // only id required for update

        const flattened = flattenAndReplace(chargebeePayload);
        const hint = {
          name: "A unique display name for the item. Must be unique.",
          metadata: "JSON Object Format",
        };
        return GenerateSchema(flattened, required, options, { id: "Item ID" }, hint);
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "items");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`Create a Sample Items`);
        }

        // Create a structured response schema
        const data = deepMergeAll(result.data.list);
        return GenerateSchema({
          ...data.item,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const input: any = context.payload.data || {};

        const itemId = input.id;

        if (!itemId) {
          throw new Error("Item ID is required to update an item.");
        }

        const unflatten = unflattenObject(input);

        delete unflatten.id; // remove from body (must be only in URL)

        const cleanedPayload = removeEmpty(unflatten);

        const result: any = await makeChargebeeRequest(
          context,
          "POST",

          `items/${itemId}`,
          cleanedPayload,
          {
            arrayObjectFields: ["bundle_items_to_add", "bundle_items_to_update", "bundle_items_to_remove"],
            objectFields: ["bundle_configuration"],
          }
        );
        if (result.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data.item,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Update Item");
      }
    },
  }, //done
  update_customer: {
    id: "update_customer",
    name: "Update Customer",
    title: "Update a Customer",
    subtitle: "Update an existing customer in Chargebee.",
    description:
      "Updates an existing customer in Chargebee with optional fields such as billing details, tax settings, and payment method information.",

    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    input_schema: {
      fields: async (): Promise<any> => {
        const chargebeePayload = {
          id: "cust_12345", // REQUIRED

          first_name: "John", //
          last_name: "Doe", //
          email: "john.doe@example.com", //
          phone: "1234567890", //
          company: "Example Corp", //

          preferred_currency_code: "USD", //
          auto_collection: "on", //
          allow_direct_debit: true, //
          net_term_days: 30, //

          client_profile_id: "", //

          taxjar_exemption_category: "", //
          offline_payment_method: "", //
          taxability: "taxable", //
          exemption_details: "", //
          customer_type: "business", //
          locale: "", //
          entity_code: "", //
          exempt_number: "", //
          invoice_notes: "", //
          auto_close_invoices: true, //
          fraud_flag: "", //
          consolidated_invoicing: true, //
          meta_data: '{"note":"updated"}', //

          tax_providers_fields: [
            {
              provider_name: "TaxJar", // Tax Provider Name
              field_id: "field_12345", // Tax Field ID
              field_value: "wholesale", // Tax Field Value
            },
          ],
        };

        const options: any = {
          auto_collection: [
            { label: "on", value: "on" },
            { label: "off", value: "off" },
          ],
          fraud_flag: [
            { label: "Safe", value: "safe" },
            { label: "Fraudulent", value: "fraudulent" },
          ],
          taxability: [
            { label: "taxable", value: "taxable" },
            { label: "exempt", value: "exempt" },
          ],
          customer_type: [
            { label: "Business", value: "business" },
            { label: "Residential", value: "residential" },
            { label: "Industrial", value: "industrial" },
            { label: "Senior Citizen", value: "senior_citizen" },
          ],
          taxjar_exemption_category: [
            { label: "Wholesale", value: "wholesale" },
            { label: "Government", value: "government" },
            { label: "Other", value: "other" },
          ],
          offline_payment_method: [
            { label: "No Preference", value: "no_preference" },
            { label: "Cash", value: "cash" },
            { label: "Check", value: "check" },

            { label: "Bank Transfer", value: "bank_transfer" },
            { label: "Ach Credit", value: "ach_credit" },

            { label: "Sepa Credit", value: "sepa_credit" },
            { label: "Boleto", value: "boleto" },

            {
              label: "US Automated Bank Transfer",
              value: "us_automated_bank_transfer",
            },
            {
              label: "EU Automated Bank Transfer",
              value: "eu_automated_bank_transfer",
            },
            {
              label: "UK Automated Bank Transfer",
              value: "uk_automated_bank_transfer",
            },

            {
              label: "JP Automated Bank Transfer",
              value: "jp_automated_bank_transfer",
            },
            {
              label: "MX Automated Bank Transfer",
              value: "mx_automated_bank_transfer",
            },
            { label: "Custom", value: "custom" },
          ],
          entity_code: [
            { label: "Federal government", value: "a" },
            { label: "State  government", value: "b" },
            { label: "Tribe/Status Indian/Indian Band", value: "c" },
            { label: "Foreign diplomat", value: "d" },
            { label: "Charitable or benevolent organization", value: "e" },
            { label: "Religious organization", value: "f" },
            { label: "Resale", value: "g" },
            { label: "Commercial agricultural production", value: "h" },
            { label: "Industrial production/manufacturer", value: "i" },
            { label: "Direct pay permit", value: "j" },
            { label: "Direct mail", value: "k" },
            { label: "Other or custom", value: "l" },
            { label: "Educational organization", value: "m" },
            { label: "Local government", value: "n" },
            { label: "Commercial aquaculture", value: "p" },
            { label: "Commercial Fishery", value: "q" },
            { label: "Non-resident", value: "r" },
            {
              label: "US Medical Device Excise Tax with exempt sales tax",
              value: "med1",
            },
            {
              label: "US Medical Device Excise Tax with taxable sales tax",
              value: "med2",
            },
          ],
        };
        const hint = {
          preferred_currency_code: "The currency code (in ISO 4217 format)",

          metadata: "JSON Object Format",
        };
        const flattened = flattenAndReplace(chargebeePayload);

        let schema = GenerateSchema(flattened, ["id"], options, { id: "Customer ID" }, hint); // mark id required

        return schema;
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "customers");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: customers`);
        }
        // Create a structured response schema
        const customerData = deepMergeAll(result.data.list);

        return GenerateSchema({
          ...customerData,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};

        const { id, ...rest } = payload;

        if (!id) {
          throw new Error("Customer ID is required to update a customer");
        }

        const unflatten = unflattenObject(rest);
        const cleanedPayload = removeEmpty(unflatten);

        const result = await makeChargebeeRequest(
          context,
          "POST",

          `customers/${id}`,
          cleanedPayload,
          {
            arrayObjectFields: ["tax_providers_fields"],
          }
        );

        if (result.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: { ...result.data },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Update Customer");
      }
    },
  }, //done.
  create_subscription: {
    id: "create_subscription",
    name: "Create Subscription",
    title: "Create a Subscription",
    subtitle: "Create a subscription for a customer in Chargebee.",
    description: "Creates a subscription with items, addons, billing, coupons, and payment options in Chargebee.",

    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const subscriptionPayload = {
          customer_id: "cust_12345", // REQUIRED
          id: "",
          business_entity_id: "",
          trial_end: "",
          billing_cycles: 1,
          mandatory_items_to_remove: "",
          net_term_days: 1,
          start_date: "",
          auto_collection: "",
          terms_to_charge: 1,
          billing_alignment_mode: "",
          offline_payment_method: "",
          po_number: "",
          coupon_ids: "",
          payment_source_id: "",
          override_relationship: true,
          invoice_notes: "",
          invoice_date: "",
          meta_data: "",
          invoice_immediately: true,
          first_invoice_pending: true,
          trial_end_action: "",
          payment_initiator: "",
          replace_primary_payment_source: true,
          free_period: 1,
          free_period_unit: "",
          contract_term_billing_cycle_on_renewal: 1,
          create_pending_invoices: true,
          auto_close_invoices: true,

          discounts: [
            {
              apply_on: "",
              duration_type: "",
              percentage: 1,
              amount: "",
              period: 1,
              period_unit: "",
              included_in_mrr: true,
              item_price_id: "",
              quantity: 1,
            },
          ],

          // MAIN ITEMS (REQUIRED)
          subscription_items: [
            {
              item_price_id: "basic-plan-USD",
              quantity: 1,
              unit_price: 1000,
              quantity_in_decimal: "",
              unit_price_in_decimal: "",
              trial_end: "",
              service_period_days: 3,
              charge_on_event: "",
              charge_once: true,
              charge_on_option: "",
              usage_accumulation_reset_frequency: "",
              billing_cycles: 12,
            },
          ],

          item_tiers: [
            {
              item_price_id: "",
              starting_unit: 1,
              ending_unit: 1,
              price: "",
              starting_unit_in_decimal: "",
              ending_unit_in_decimal: "",
              price_in_decimal: "",
              pricing_type: "",
              package_size: 4,
            },
          ],

          // COUPONS

          statement_descriptor: { descriptor: "" },

          contract_term: {
            action_at_term_end: "",
            cancellation_cutoff_period: "",
          },

          payment_intent: {
            id: "",
            gateway_account_id: "",
            gw_token: "",
            payment_method_type: "",
            additional_information: "",
            reference_id: "",
          },

          billing_override: {
            max_excess_payment_usage: 111,
            max_refundable_credits_usage: 1,
          },

          shipping_address: {
            first_name: "John",
            last_name: "Doe",
            line1: "123 Main St",
            line2: "",
            line3: "",
            state_code: "",
            email: "",
            company: "",
            phone: "",
            state: "",
            zip: "",
            validation_status: "",
            city: "New York",
            country: "US",
          },
        };

        const itempriceidsDropdown = await getAllItemPrices(context);
        const paymentsourceDropDown = await getAllPaymentSources(context);
        const couponDropdown = await getAllCoupons(context);

        const options: any = {
          auto_collection: [
            { label: "on", value: "on" },
            { label: "off", value: "off" },
          ],

          "subscription_items::0:item_price_id": itempriceidsDropdown,
          "discounts::0:item_price_id": itempriceidsDropdown,
          "item_tiers::0:item_price_id": itempriceidsDropdown,

          billing_alignment_mode: [
            { label: "immediate", value: "immediate" },
            { label: "delayed", value: "delayed" },
          ],

          free_period_unit: [
            { label: "day", value: "day" },
            { label: "week", value: "week" },
            { label: "month", value: "month" },
            { label: "year", value: "year" },
          ],

          trial_end_action: [
            { label: "site_default", value: "site_default" },
            { label: "plan_default", value: "plan_default" },
            { label: "activate_subscription", value: "activate_subscription" },
            { label: "cancel_subscription", value: "cancel_subscription" },
          ],

          payment_initiator: [
            { label: "customer", value: "customer" },
            { label: "merchant", value: "merchant" },
          ],

          "shipping_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],

          "payment_intent:payment_method_type": [
            { label: "card", value: "card" },
            { label: "ideal", value: "ideal" },
            { label: "sofort", value: "sofort" },
            { label: "bancontact", value: "bancontact" },
            { label: "google_pay", value: "google_pay" },
            { label: "dotpay", value: "dotpay" },
            { label: "giropay", value: "giropay" },
            { label: "apple_pay", value: "apple_pay" },
            { label: "upi", value: "upi" },
            { label: "netbanking_emandates", value: "netbanking_emandates" },
            {
              label: "paypal_express_checkout",
              value: "paypal_express_checkout",
            },
            { label: "direct_debit", value: "direct_debit" },
            { label: "boleto", value: "boleto" },
            { label: "venmo", value: "venmo" },
            { label: "amazon_payments", value: "amazon_payments" },
            { label: "pay_to", value: "pay_to" },
            { label: "faster_payments", value: "faster_payments" },
            { label: "sepa_instant_transfer", value: "sepa_instant_transfer" },
            { label: "klarna_pay_now", value: "klarna_pay_now" },
            { label: "online_banking_poland", value: "online_banking_poland" },
            {
              label: "payconiq_by_bancontact",
              value: "payconiq_by_bancontact",
            },
            {
              label: "electronic_payment_standard",
              value: "electronic_payment_standard",
            },
            { label: "kbc_payment_button", value: "kbc_payment_button" },
            { label: "pay_by_bank", value: "pay_by_bank" },
            { label: "trustly", value: "trustly" },
            { label: "stablecoin", value: "stablecoin" },
          ],

          "contract_term:action_at_term_end": [
            { label: "renew", value: "renew" },
            { label: "evergreen", value: "evergreen" },
            { label: "cancel", value: "cancel" },
          ],

          "subscription_items::0:charge_on_event": [
            { label: "subscription_creation", value: "subscription_creation" },
            {
              label: "subscription_trial_start",
              value: "subscription_trial_start",
            },
            { label: "plan_activation", value: "plan_activation" },
            {
              label: "subscription_activation",
              value: "subscription_activation",
            },
            { label: "contract_termination", value: "contract_termination" },
          ],

          "subscription_items::0:charge_on_option": [
            { label: "immediately", value: "immediately" },
            { label: "on_event", value: "on_event" },
          ],

          "subscription_items::0:usage_accumulation_reset_frequency": [
            { label: "never", value: "never" },
            {
              label: "subscription_billing_frequency",
              value: "subscription_billing_frequency",
            },
          ],

          "discounts::0:apply_on": [
            { label: "invoice_amount", value: "invoice_amount" },
            { label: "specific_item_price", value: "specific_item_price" },
          ],

          "discounts::0:duration_type": [
            { label: "one_time", value: "one_time" },
            { label: "forever", value: "forever" },
            { label: "limited_period", value: "limited_period" },
          ],

          "discounts::0:period_unit": [
            { label: "day", value: "day" },
            { label: "month", value: "month" },
            { label: "week", value: "week" },
            { label: "year", value: "year" },
          ],

          offline_payment_method: [
            { label: "No Preference", value: "no_preference" },
            { label: "Cash", value: "cash" },
            { label: "Check", value: "check" },
            { label: "Bank Transfer", value: "bank_transfer" },
            { label: "Ach Credit", value: "ach_credit" },
            { label: "Sepa Credit", value: "sepa_credit" },
            { label: "Boleto", value: "boleto" },
            {
              label: "US Automated Bank Transfer",
              value: "us_automated_bank_transfer",
            },
            {
              label: "EU Automated Bank Transfer",
              value: "eu_automated_bank_transfer",
            },
            {
              label: "UK Automated Bank Transfer",
              value: "uk_automated_bank_transfer",
            },
            {
              label: "JP Automated Bank Transfer",
              value: "jp_automated_bank_transfer",
            },
            {
              label: "MX Automated Bank Transfer",
              value: "mx_automated_bank_transfer",
            },
            { label: "Custom", value: "custom" },
          ],

          "item_tiers::0:pricing_type": [
            { label: "per_unit", value: "per_unit" },
            { label: "flat_fee", value: "flat_fee" },
            { label: "package", value: "package" },
          ],

          payment_source_id: paymentsourceDropDown,
          coupon_ids: couponDropdown,
        };
        const hint = {
          trial_end: "timestamp(UTC) in seconds",
          start_date: "timestamp(UTC) in seconds",
          invoice_date: "timestamp(UTC) in seconds",
          preferred_currency_code: "The currency code (in ISO 4217 format)",

          "payment_intent:additional_information": "JSON Object Format",
          "subscription_items::0:subscription_items": "timestamp(UTC) in seconds",
          "shipping_address:state_code": "The ISO 3166-2 state/province code without the country prefix.",
          "shipping_address:country": "Must be one of ISO 3166 alpha-2 country code .",

          metadata: "JSON Object Format",
        };
        const flattened = flattenAndReplace(subscriptionPayload);

        const data = GenerateSchema(
          flattened,
          ["customer_id", "subscription_items::0:item_price_id"],
          options,
          { id: "ID" },
          hint
        );

        return data;
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }
        // Create a structured response schema
        const subscriptionData = deepMergeAll(result.data.list);
        const dd = {
          ...subscriptionData,
          invoice: {
            id: "68",
            customer_id: "6obDfVBMs4gSP5C",
            subscription_id: "gHkHVBNrH6wDEx",
            recurring: true,
            status: "paid",
            date: 1771237317,
            due_date: 1771237317,
            net_term_days: 0,
            po_number: "ak24",
            price_type: "tax_exclusive",
            exchange_rate: 1,
            total: 63375,
            amount_due: 0,
            amount_adjusted: 0,
            amount_paid: 63375,
            paid_at: 1771237317,
            write_off_amount: 0,
            credits_applied: 0,
            updated_at: 1771237317,
            resource_version: 1771237317469,
            deleted: false,
            object: "invoice",
            first_invoice: true,
            amount_to_collect: 0,
            round_off_amount: 0,
            new_sales_amount: 63375,
            has_advance_charges: true,
            currency_code: "INR",
            base_currency_code: "INR",
            generated_at: 1771237317,
            is_gifted: false,
            term_finalized: true,
            channel: "web",
            tax: 0,
            line_items: [
              {
                id: "li_gHkHVBNrH8wDF0",
                date_from: 1783641600,
                date_to: 1815177600,
                unit_amount: 169000,
                quantity: 1,
                amount: 169000,
                pricing_model: "flat_fee",
                is_taxed: false,
                tax_amount: 0,
                object: "line_item",
                subscription_id: "gHkHVBNrH6wDEx",
                customer_id: "6obDfVBMs4gSP5C",
                description: "Enterprise Suite Annual",
                entity_type: "plan_item_price",
                entity_id: "cbdemo_enterprise-suite-annual",
                tax_exempt_reason: "tax_not_configured",
                discount_amount: 105625,
                item_level_discount_amount: 0,
              },
            ],
            discounts: [
              {
                object: "discount",
                entity_type: "document_level_coupon",
                description: "Annual Discount",
                amount: 42250,
                entity_id: "cbdemo_yearlyspecial",
                discount_percentage: 25,
                discount_type: "percentage",
              },
              {
                object: "discount",
                entity_type: "document_level_discount",
                description: "50% off",
                amount: 63375,
                entity_id: "gHkHVBNrH70DEy",
                discount_percentage: 50,
                discount_type: "percentage",
              },
            ],
            line_item_discounts: [
              {
                object: "line_item_discount",
                line_item_id: "li_gHkHVBNrH8wDF0",
                discount_type: "document_level_coupon",
                discount_amount: 42250,
                coupon_id: "cbdemo_yearlyspecial",
                entity_id: "cbdemo_yearlyspecial",
              },
              {
                object: "line_item_discount",
                line_item_id: "li_gHkHVBNrH8wDF0",
                discount_type: "document_level_discount",
                discount_amount: 63375,
                coupon_id: "gHkHVBNrH70DEy",
                entity_id: "gHkHVBNrH70DEy",
              },
            ],
            sub_total: 169000,
            linked_payments: [
              {
                txn_id: "txn_gHkHVBNrHAxDF3",
                applied_amount: 63375,
                applied_at: 1771237317,
                txn_status: "success",
                txn_date: 1771237317,
                txn_amount: 63375,
              },
            ],
            applied_credits: [],
            reference_transactions: [
              {
                txn_id: "txn_gHkHVBNrHAxDF3",
                applied_amount: 63375,
                applied_at: 1771237317,
                txn_type: "payment",
                txn_status: "success",
                txn_date: 1771237317,
                txn_amount: 63375,
              },
            ],
            adjustment_credit_notes: [],
            issued_credit_notes: [],
            linked_orders: [],
            dunning_attempts: [],
            billing_address: {
              first_name: "Abdul",
              last_name: "Mannan",
              email: "mo@test.com",
              company: "dko",
              phone: "2",
              line1: "2",
              line2: "teo",
              line3: "one",
              city: "New York",
              state_code: "NY",
              state: "New York",
              country: "US",
              zip: "10001",
              validation_status: "not_validated",
              object: "billing_address",
            },
            shipping_address: {
              first_name: "one",
              last_name: "one one",
              email: "john@example.com",
              company: "Acme",
              phone: "1234567890",
              line1: "123 Main St",
              line2: "street",
              line3: "south",
              city: "New York",
              state_code: "NY",
              state: "New York",
              country: "US",
              zip: "10001",
              validation_status: "valid",
              object: "shipping_address",
            },
            notes: [
              {
                note: "Sample invoice notes",
                entity_type: "subscription",
                entity_id: "gHkHVBNrH6wDEx",
              },
              {
                note: "the sample notes of the phoen",
                entity_type: "customer",
                entity_id: "6obDfVBMs4gSP5C",
              },
            ],
            site_details_at_creation: {
              timezone: "Asia/Calcutta",
            },
          },
          credit_notes: [
            {
              id: "TEST-CN-9",
              customer_id: "6obDfVBMs4gSP5C",
              subscription_id: "gHkHVBNrH6wDEx",
              reference_invoice_id: "68",
              type: "refundable",
              reason_code: "subscription_change",
              status: "refund_due",
              date: 1771239508,
              price_type: "tax_exclusive",
              exchange_rate: 1,
              total: 63375,
              amount_allocated: 0,
              amount_refunded: 0,
              amount_available: 63375,
              generated_at: 1771239508,
              updated_at: 1771239508,
              channel: "web",
              resource_version: 1771239508476,
              deleted: false,
              object: "credit_note",
              create_reason_code: "Subscription Change",
              currency_code: "INR",
              round_off_amount: 0,
              fractional_correction: 0,
              base_currency_code: "INR",
              sub_total: 169000,
              line_items: [
                {
                  id: "li_16Blz7VBO0T9FIeV",
                  date_from: 1783641600,
                  date_to: 1815177600,
                  unit_amount: 169000,
                  quantity: 1,
                  amount: 169000,
                  pricing_model: "flat_fee",
                  is_taxed: false,
                  tax_amount: 0,
                  object: "line_item",
                  subscription_id: "gHkHVBNrH6wDEx",
                  customer_id: "6obDfVBMs4gSP5C",
                  description: "Enterprise Suite Annual - Prorated Credits for 10-Jul-2026 - 10-Jul-2027",
                  entity_type: "plan_item_price",
                  entity_id: "cbdemo_enterprise-suite-annual",
                  reference_line_item_id: "li_gHkHVBNrH8wDF0",
                  tax_exempt_reason: "tax_not_configured",
                  discount_amount: 105625,
                  item_level_discount_amount: 0,
                },
              ],
              discounts: [
                {
                  object: "discount",
                  entity_type: "document_level_coupon",
                  description: "Annual Discount",
                  amount: 42250,
                  entity_id: "cbdemo_yearlyspecial",
                  discount_percentage: 25,
                  discount_type: "percentage",
                },
                {
                  object: "discount",
                  entity_type: "document_level_discount",
                  description: "50% off",
                  amount: 63375,
                  entity_id: "gHkHVBNrH70DEy",
                  discount_percentage: 50,
                  discount_type: "percentage",
                },
              ],
              taxes: [],
              line_item_taxes: [],
              line_item_discounts: [
                {
                  object: "line_item_discount",
                  line_item_id: "li_16Blz7VBO0T9FIeV",
                  discount_type: "document_level_coupon",
                  discount_amount: 42250,
                  coupon_id: "cbdemo_yearlyspecial",
                  entity_id: "cbdemo_yearlyspecial",
                },
                {
                  object: "line_item_discount",
                  line_item_id: "li_16Blz7VBO0T9FIeV",
                  discount_type: "document_level_discount",
                  discount_amount: 63375,
                  coupon_id: "gHkHVBNrH70DEy",
                  entity_id: "gHkHVBNrH70DEy",
                },
              ],
              linked_refunds: [],
              allocations: [],
              billing_address: {
                first_name: "Abdul",
                last_name: "Mannan",
                email: "mo@test.com",
                company: "dko",
                phone: "2",
                line1: "2",
                line2: "teo",
                line3: "one",
                city: "New York",
                state_code: "NY",
                state: "New York",
                country: "US",
                zip: "10001",
                validation_status: "not_validated",
                object: "billing_address",
              },
              shipping_address: {
                first_name: "one",
                last_name: "one one",
                email: "john@example.com",
                company: "Acme",
                phone: "1234567890",
                line1: "123 Main St",
                line2: "street",
                line3: "south",
                city: "New York",
                state_code: "NY",
                state: "New York",
                country: "US",
                zip: "10001",
                validation_status: "valid",
                object: "shipping_address",
              },
              customer_notes: "",
              site_details_at_creation: {
                timezone: "Asia/Calcutta",
              },
            },
          ],

          unbilled_charges: [
            {
              amount: 500,
              currency_code: "USD",
              customer_id: "__test__5SK2lmRmS627Arv5X",
              date_from: 1517483456,
              date_to: 1517483456,
              deleted: false,
              description: "SSL Charge USD Monthly",
              discount_amount: 0,
              entity_id: "ssl-charge-USD",
              entity_type: "charge_item_price",
              id: "li___test__5SK2lmRmS627B3A5f",
              is_voided: false,
              object: "unbilled_charge",
              pricing_model: "flat_fee",
              quantity: 1,
              subscription_id: "__test__5SK2lmRmS627AvF5Z",
              unit_amount: 500,
            },
          ],
        };
        return GenerateSchema({
          ...dd,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};

        const unflattened = unflattenObject(payload);
        const cleanedPayload = removeEmpty(unflattened);

        // 🔹 Normalize coupon_ids
        if (cleanedPayload.coupon_ids !== undefined) {
          const normalizedCoupons = normalizeCouponIds(cleanedPayload.coupon_ids);

          if (normalizedCoupons) {
            cleanedPayload.coupon_ids = normalizedCoupons;
          } else {
            delete cleanedPayload.coupon_ids;
          }
        }

        const customerId = cleanedPayload.customer_id;

        if (!customerId) {
          throw new Error("customer_id is required");
        }

        delete cleanedPayload.customer_id;

        const endpoint: any = `customers/${customerId}/subscription_for_items`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, cleanedPayload, {
          arrayObjectFields: ["subscription_items", "discounts", "item_tiers"],
          objectFields: [
            "shipping_address",
            "statement_descriptor",
            "payment_intent",
            "contract_term",
            "billing_override",
          ],
        });

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Create Subscription For Items");
      }
    },
  }, //done
  update_subscription: {
    id: "update_subscription",
    name: "Update Subscription",
    title: "Update a Subscription",
    subtitle: "Update  a subscription for a customer in Chargebee.",
    description: "Updates a subscription with items, addons, billing, coupons, and payment options in Chargebee.",

    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: false,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const subscriptionPayload = {
          subscription_id: "",
          replace_items_list: true,
          reactivate_from: "",
          replace_coupon_list: true,
          contract_term_billing_cycle_on_renewal: 1,
          free_period: 1,
          free_period_unit: "",
          prorate: true,
          end_of_term: true,
          force_term_reset: true,
          customer_id: "cust_12345", // REQUIRED
          business_entity_id: "",
          reactivate: true,
          token_id: "",
          trial_end: "",
          billing_cycles: 1,
          changes_scheduled_at: "",
          change_option: "",
          mandatory_items_to_remove: "",
          net_term_days: 1,
          start_date: "",
          auto_collection: "",
          terms_to_charge: 1,
          billing_alignment_mode: "",
          offline_payment_method: "",
          po_number: "",
          invoice_usages: true,
          coupon_ids: "",
          payment_source_id: "",
          override_relationship: true,
          invoice_notes: "",
          invoice_date: "",
          meta_data: "",
          invoice_immediately: true,
          first_invoice_pending: true,
          trial_end_action: "",
          payment_initiator: "",
          replace_primary_payment_source: true,

          create_pending_invoices: true,
          auto_close_invoices: true,
          card: {
            gateway_account_id: "",
            first_name: "",
            last_name: "",
            number: "",
            expiry_month: 1,
            expiry_year: 1,
            cvv: "",
            preferred_scheme: "",

            billing_addr1: "",
            billing_addr2: "",
            billing_city: "",
            billing_state_code: "",
            billing_state: "",
            billing_zip: "",
            billing_country: "",
            additional_information: "",
          },
          payment_method: {
            type: "",
            gateway_account_id: "",
            reference_id: "",
            tmp_token: "",
            issuing_country: "",
            additional_information: "",
          },
          discounts: [
            {
              apply_on: "",
              duration_type: "",
              percentage: 1,
              amount: "",
              period: 1,
              period_unit: "",
              included_in_mrr: true,
              item_price_id: "",
              quantity: 1,
            },
          ],

          // MAIN ITEMS (REQUIRED)
          subscription_items: [
            {
              item_price_id: "basic-plan-USD",
              quantity: 1,
              unit_price: 1000,
              quantity_in_decimal: "",
              unit_price_in_decimal: "",
              trial_end: "",
              service_period_days: 3,
              charge_on_event: "",
              charge_once: true,
              charge_on_option: "",
              usage_accumulation_reset_frequency: "",
              billing_cycles: 12,
            },
          ],

          item_tiers: [
            {
              item_price_id: "",
              starting_unit: 1,
              ending_unit: 1,
              price: "",
              starting_unit_in_decimal: "",
              ending_unit_in_decimal: "",
              price_in_decimal: "",
              pricing_type: "",
              package_size: 4,
            },
          ],

          // COUPONS

          statement_descriptor: { descriptor: "" },

          contract_term: {
            action_at_term_end: "",
            cancellation_cutoff_period: "",
          },

          payment_intent: {
            id: "",
            gateway_account_id: "",
            gw_token: "",
            payment_method_type: "",
            additional_information: "",
            reference_id: "",
          },

          billing_override: {
            max_excess_payment_usage: 111,
            max_refundable_credits_usage: 1,
          },

          shipping_address: {
            first_name: "John",
            last_name: "Doe",
            line1: "123 Main St",
            line2: "",
            line3: "",
            state_code: "",
            email: "",
            company: "",
            phone: "",
            state: "",
            zip: "",
            validation_status: "",
            city: "New York",
            country: "US",
          },
          customer: {
            vat_number: "",
            vat_number_prefix: "",
            entity_identifier_scheme: "",
            is_einvoice_enabled: true,
            einvoicing_method: "",
            entity_identifier_standard: "",
            business_customer_without_vat_number: true,
            registered_for_gst: true,
          },
          billing_address: {
            first_name: "John",
            last_name: "Doe",
            line1: "123 Main St",
            line2: "",
            line3: "",
            state_code: "",
            email: "",
            company: "",
            phone: "",
            state: "",
            zip: "",
            validation_status: "",
            city: "New York",
            country: "US",
          },
        };

        const itempriceidsDropdown = await getAllItemPrices(context);
        const paymentsourceDropDown = await getAllPaymentSources(context);
        const couponDropdown = await getAllCoupons(context);

        const options: any = {
          change_option: [
            { label: "immediately", value: "immediately" },
            { label: "end_of_term", value: "end_of_term" },
            { label: "specific_date", value: "specific_date" },
          ],
          auto_collection: [
            { label: "on", value: "on" },
            { label: "off", value: "off" },
          ],
          "payment_method:type": [
            { label: "card", value: "card" },
            { label: "ideal", value: "ideal" },
            { label: "sofort", value: "sofort" },
            { label: "bancontact", value: "bancontact" },
            { label: "google_pay", value: "google_pay" },
            { label: "dotpay", value: "dotpay" },
            { label: "giropay", value: "giropay" },
            { label: "apple_pay", value: "apple_pay" },
            { label: "upi", value: "upi" },
            { label: "netbanking_emandates", value: "netbanking_emandates" },
            {
              label: "paypal_express_checkout",
              value: "paypal_express_checkout",
            },
            { label: "direct_debit", value: "direct_debit" },
            { label: "boleto", value: "boleto" },
            { label: "venmo", value: "venmo" },
            { label: "amazon_payments", value: "amazon_payments" },
            { label: "pay_to", value: "pay_to" },
            { label: "faster_payments", value: "faster_payments" },
            { label: "sepa_instant_transfer", value: "sepa_instant_transfer" },
            { label: "klarna_pay_now", value: "klarna_pay_now" },
            { label: "online_banking_poland", value: "online_banking_poland" },
            {
              label: "payconiq_by_bancontact",
              value: "payconiq_by_bancontact",
            },
            {
              label: "electronic_payment_standard",
              value: "electronic_payment_standard",
            },
            { label: "kbc_payment_button", value: "kbc_payment_button" },
            { label: "pay_by_bank", value: "pay_by_bank" },
            { label: "trustly", value: "trustly" },
            { label: "stablecoin", value: "stablecoin" },
          ],

          "subscription_items::0:item_price_id": itempriceidsDropdown,
          "discounts::0:item_price_id": itempriceidsDropdown,
          "contract_term:action_at_term_end": [
            { label: "renew", value: "renew" },
            { label: "evergreen", value: "evergreen" },
            { label: "cancel", value: "cancel" },
            { label: "renew_once", value: "renew_once" },
          ],
          "item_tiers::0:item_price_id": itempriceidsDropdown,
          "customer:einvoicing_method": [
            { label: "automatic", value: "automatic" },
            { label: "manual", value: "manual" },
            { label: "site_default", value: "site_default" },
          ],
          billing_alignment_mode: [
            { label: "immediate", value: "immediate" },
            { label: "delayed", value: "delayed" },
          ],
          "card:preferred_scheme": [
            { label: "cartes_bancaires", value: "cartes_bancaires" },
            { label: "mastercard", value: "mastercard" },
            { label: "visa", value: "visa" },
          ],
          free_period_unit: [
            { label: "day", value: "day" },
            { label: "week", value: "week" },
            { label: "month", value: "month" },
            { label: "year", value: "year" },
          ],

          trial_end_action: [
            { label: "site_default", value: "site_default" },
            { label: "plan_default", value: "plan_default" },
            { label: "activate_subscription", value: "activate_subscription" },
            { label: "cancel_subscription", value: "cancel_subscription" },
          ],

          payment_initiator: [
            { label: "customer", value: "customer" },
            { label: "merchant", value: "merchant" },
          ],

          "shipping_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],
          "billing_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],

          "payment_intent:payment_method_type": [
            { label: "card", value: "card" },
            { label: "ideal", value: "ideal" },
            { label: "sofort", value: "sofort" },
            { label: "bancontact", value: "bancontact" },
            { label: "google_pay", value: "google_pay" },
            { label: "dotpay", value: "dotpay" },
            { label: "giropay", value: "giropay" },
            { label: "apple_pay", value: "apple_pay" },
            { label: "upi", value: "upi" },
            { label: "netbanking_emandates", value: "netbanking_emandates" },
            {
              label: "paypal_express_checkout",
              value: "paypal_express_checkout",
            },
            { label: "direct_debit", value: "direct_debit" },
            { label: "boleto", value: "boleto" },
            { label: "venmo", value: "venmo" },
            { label: "amazon_payments", value: "amazon_payments" },
            { label: "pay_to", value: "pay_to" },
            { label: "faster_payments", value: "faster_payments" },
            { label: "sepa_instant_transfer", value: "sepa_instant_transfer" },
            { label: "klarna_pay_now", value: "klarna_pay_now" },
            { label: "online_banking_poland", value: "online_banking_poland" },
            {
              label: "payconiq_by_bancontact",
              value: "payconiq_by_bancontact",
            },
            {
              label: "electronic_payment_standard",
              value: "electronic_payment_standard",
            },
            { label: "kbc_payment_button", value: "kbc_payment_button" },
            { label: "pay_by_bank", value: "pay_by_bank" },
            { label: "trustly", value: "trustly" },
            { label: "stablecoin", value: "stablecoin" },
          ],

          "subscription_items::0:charge_on_event": [
            { label: "subscription_creation", value: "subscription_creation" },
            {
              label: "subscription_trial_start",
              value: "subscription_trial_start",
            },
            { label: "plan_activation", value: "plan_activation" },
            {
              label: "subscription_activation",
              value: "subscription_activation",
            },
            { label: "contract_termination", value: "contract_termination" },
          ],

          "subscription_items::0:charge_on_option": [
            { label: "immediately", value: "immediately" },
            { label: "on_event", value: "on_event" },
          ],

          "subscription_items::0:usage_accumulation_reset_frequency": [
            { label: "never", value: "never" },
            {
              label: "subscription_billing_frequency",
              value: "subscription_billing_frequency",
            },
          ],

          "discounts:apply_on": [
            { label: "invoice_amount", value: "invoice_amount" },
            { label: "specific_item_price", value: "specific_item_price" },
          ],

          "discounts:duration_type": [
            { label: "one_time", value: "one_time" },
            { label: "forever", value: "forever" },
            { label: "limited_period", value: "limited_period" },
          ],

          "discounts:period_unit": [
            { label: "day", value: "day" },
            { label: "month", value: "month" },
            { label: "week", value: "week" },
            { label: "year", value: "year" },
          ],

          offline_payment_method: [
            { label: "No Preference", value: "no_preference" },
            { label: "Cash", value: "cash" },
            { label: "Check", value: "check" },
            { label: "Bank Transfer", value: "bank_transfer" },
            { label: "Ach Credit", value: "ach_credit" },
            { label: "Sepa Credit", value: "sepa_credit" },
            { label: "Boleto", value: "boleto" },
            {
              label: "US Automated Bank Transfer",
              value: "us_automated_bank_transfer",
            },
            {
              label: "EU Automated Bank Transfer",
              value: "eu_automated_bank_transfer",
            },
            {
              label: "UK Automated Bank Transfer",
              value: "uk_automated_bank_transfer",
            },
            {
              label: "JP Automated Bank Transfer",
              value: "jp_automated_bank_transfer",
            },
            {
              label: "MX Automated Bank Transfer",
              value: "mx_automated_bank_transfer",
            },
            { label: "Custom", value: "custom" },
          ],

          "item_tiers:pricing_type": [
            { label: "per_unit", value: "per_unit" },
            { label: "flat_fee", value: "flat_fee" },
            { label: "package", value: "package" },
          ],

          payment_source_id: paymentsourceDropDown,
          coupon_ids: couponDropdown,
        };
        const hint = {
          trial_end: "timestamp(UTC) in seconds",
          start_date: "timestamp(UTC) in seconds",
          reactivate_from: "timestamp(UTC) in seconds",
          changes_scheduled_at: "timestamp(UTC) in seconds",
          invoice_date: "timestamp(UTC) in seconds",
          preferred_currency_code: "The currency code (in ISO 4217 format)",
          "card:billing_state_code": "The ISO 3166-2 state/province code without the country prefix.",
          "card:billing_country": "Must be one of ISO 3166 alpha-2 country code .",
          "payment_method:issuing_country": "Must be one of ISO 3166 alpha-2 country code .",

          "card:additional_information": "JSON Object Format",
          "payment_method:additional_information": "JSON Object Format",

          "billing_address:state_code": "The ISO 3166-2 state/province code without the country prefix.",
          "billing_address:country": "Must be one of ISO 3166 alpha-2 country code .",
          "payment_intent:additional_information": "JSON Object Format",
          "subscription_items::0:subscription_items": "timestamp(UTC) in seconds",
          "shipping_address:state_code": "The ISO 3166-2 state/province code without the country prefix.",
          "shipping_address:country": "Must be one of ISO 3166 alpha-2 country code .",
          "subscription_items::0:trial_end": "timestamp(UTC) in seconds",

          metadata: "JSON Object Format",
        };
        const flattened = flattenAndReplace(subscriptionPayload);

        const data = GenerateSchema(flattened, ["subscription_id"], options, {
          subscription_id: "Subscription ID",
        });

        return data;
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }

        // Create a structured response schema
        const subscriptionData = deepMergeAll(result.data.list);
        const dd = {
          ...subscriptionData,
          invoice: {
            id: "68",
            customer_id: "6obDfVBMs4gSP5C",
            subscription_id: "gHkHVBNrH6wDEx",
            recurring: true,
            status: "paid",
            date: 1771237317,
            due_date: 1771237317,
            net_term_days: 0,
            po_number: "ak24",
            price_type: "tax_exclusive",
            exchange_rate: 1,
            total: 63375,
            amount_due: 0,
            amount_adjusted: 0,
            amount_paid: 63375,
            paid_at: 1771237317,
            write_off_amount: 0,
            credits_applied: 0,
            updated_at: 1771237317,
            resource_version: 1771237317469,
            deleted: false,
            object: "invoice",
            first_invoice: true,
            amount_to_collect: 0,
            round_off_amount: 0,
            new_sales_amount: 63375,
            has_advance_charges: true,
            currency_code: "INR",
            base_currency_code: "INR",
            generated_at: 1771237317,
            is_gifted: false,
            term_finalized: true,
            channel: "web",
            tax: 0,
            line_items: [
              {
                id: "li_gHkHVBNrH8wDF0",
                date_from: 1783641600,
                date_to: 1815177600,
                unit_amount: 169000,
                quantity: 1,
                amount: 169000,
                pricing_model: "flat_fee",
                is_taxed: false,
                tax_amount: 0,
                object: "line_item",
                subscription_id: "gHkHVBNrH6wDEx",
                customer_id: "6obDfVBMs4gSP5C",
                description: "Enterprise Suite Annual",
                entity_type: "plan_item_price",
                entity_id: "cbdemo_enterprise-suite-annual",
                tax_exempt_reason: "tax_not_configured",
                discount_amount: 105625,
                item_level_discount_amount: 0,
              },
            ],
            discounts: [
              {
                object: "discount",
                entity_type: "document_level_coupon",
                description: "Annual Discount",
                amount: 42250,
                entity_id: "cbdemo_yearlyspecial",
                discount_percentage: 25,
                discount_type: "percentage",
              },
              {
                object: "discount",
                entity_type: "document_level_discount",
                description: "50% off",
                amount: 63375,
                entity_id: "gHkHVBNrH70DEy",
                discount_percentage: 50,
                discount_type: "percentage",
              },
            ],
            line_item_discounts: [
              {
                object: "line_item_discount",
                line_item_id: "li_gHkHVBNrH8wDF0",
                discount_type: "document_level_coupon",
                discount_amount: 42250,
                coupon_id: "cbdemo_yearlyspecial",
                entity_id: "cbdemo_yearlyspecial",
              },
              {
                object: "line_item_discount",
                line_item_id: "li_gHkHVBNrH8wDF0",
                discount_type: "document_level_discount",
                discount_amount: 63375,
                coupon_id: "gHkHVBNrH70DEy",
                entity_id: "gHkHVBNrH70DEy",
              },
            ],
            sub_total: 169000,
            linked_payments: [
              {
                txn_id: "txn_gHkHVBNrHAxDF3",
                applied_amount: 63375,
                applied_at: 1771237317,
                txn_status: "success",
                txn_date: 1771237317,
                txn_amount: 63375,
              },
            ],
            applied_credits: [],
            reference_transactions: [
              {
                txn_id: "txn_gHkHVBNrHAxDF3",
                applied_amount: 63375,
                applied_at: 1771237317,
                txn_type: "payment",
                txn_status: "success",
                txn_date: 1771237317,
                txn_amount: 63375,
              },
            ],
            adjustment_credit_notes: [],
            issued_credit_notes: [],
            linked_orders: [],
            dunning_attempts: [],
            billing_address: {
              first_name: "Abdul",
              last_name: "Mannan",
              email: "mo@test.com",
              company: "dko",
              phone: "2",
              line1: "2",
              line2: "teo",
              line3: "one",
              city: "New York",
              state_code: "NY",
              state: "New York",
              country: "US",
              zip: "10001",
              validation_status: "not_validated",
              object: "billing_address",
            },
            shipping_address: {
              first_name: "one",
              last_name: "one one",
              email: "john@example.com",
              company: "Acme",
              phone: "1234567890",
              line1: "123 Main St",
              line2: "street",
              line3: "south",
              city: "New York",
              state_code: "NY",
              state: "New York",
              country: "US",
              zip: "10001",
              validation_status: "valid",
              object: "shipping_address",
            },
            notes: [
              {
                note: "Sample invoice notes",
                entity_type: "subscription",
                entity_id: "gHkHVBNrH6wDEx",
              },
              {
                note: "the sample notes of the phoen",
                entity_type: "customer",
                entity_id: "6obDfVBMs4gSP5C",
              },
            ],
            site_details_at_creation: {
              timezone: "Asia/Calcutta",
            },
          },
          credit_notes: [
            {
              id: "TEST-CN-9",
              customer_id: "6obDfVBMs4gSP5C",
              subscription_id: "gHkHVBNrH6wDEx",
              reference_invoice_id: "68",
              type: "refundable",
              reason_code: "subscription_change",
              status: "refund_due",
              date: 1771239508,
              price_type: "tax_exclusive",
              exchange_rate: 1,
              total: 63375,
              amount_allocated: 0,
              amount_refunded: 0,
              amount_available: 63375,
              generated_at: 1771239508,
              updated_at: 1771239508,
              channel: "web",
              resource_version: 1771239508476,
              deleted: false,
              object: "credit_note",
              create_reason_code: "Subscription Change",
              currency_code: "INR",
              round_off_amount: 0,
              fractional_correction: 0,
              base_currency_code: "INR",
              sub_total: 169000,
              line_items: [
                {
                  id: "li_16Blz7VBO0T9FIeV",
                  date_from: 1783641600,
                  date_to: 1815177600,
                  unit_amount: 169000,
                  quantity: 1,
                  amount: 169000,
                  pricing_model: "flat_fee",
                  is_taxed: false,
                  tax_amount: 0,
                  object: "line_item",
                  subscription_id: "gHkHVBNrH6wDEx",
                  customer_id: "6obDfVBMs4gSP5C",
                  description: "Enterprise Suite Annual - Prorated Credits for 10-Jul-2026 - 10-Jul-2027",
                  entity_type: "plan_item_price",
                  entity_id: "cbdemo_enterprise-suite-annual",
                  reference_line_item_id: "li_gHkHVBNrH8wDF0",
                  tax_exempt_reason: "tax_not_configured",
                  discount_amount: 105625,
                  item_level_discount_amount: 0,
                },
              ],
              discounts: [
                {
                  object: "discount",
                  entity_type: "document_level_coupon",
                  description: "Annual Discount",
                  amount: 42250,
                  entity_id: "cbdemo_yearlyspecial",
                  discount_percentage: 25,
                  discount_type: "percentage",
                },
                {
                  object: "discount",
                  entity_type: "document_level_discount",
                  description: "50% off",
                  amount: 63375,
                  entity_id: "gHkHVBNrH70DEy",
                  discount_percentage: 50,
                  discount_type: "percentage",
                },
              ],
              taxes: [],
              line_item_taxes: [],
              line_item_discounts: [
                {
                  object: "line_item_discount",
                  line_item_id: "li_16Blz7VBO0T9FIeV",
                  discount_type: "document_level_coupon",
                  discount_amount: 42250,
                  coupon_id: "cbdemo_yearlyspecial",
                  entity_id: "cbdemo_yearlyspecial",
                },
                {
                  object: "line_item_discount",
                  line_item_id: "li_16Blz7VBO0T9FIeV",
                  discount_type: "document_level_discount",
                  discount_amount: 63375,
                  coupon_id: "gHkHVBNrH70DEy",
                  entity_id: "gHkHVBNrH70DEy",
                },
              ],
              linked_refunds: [],
              allocations: [],
              billing_address: {
                first_name: "Abdul",
                last_name: "Mannan",
                email: "mo@test.com",
                company: "dko",
                phone: "2",
                line1: "2",
                line2: "teo",
                line3: "one",
                city: "New York",
                state_code: "NY",
                state: "New York",
                country: "US",
                zip: "10001",
                validation_status: "not_validated",
                object: "billing_address",
              },
              shipping_address: {
                first_name: "one",
                last_name: "one one",
                email: "john@example.com",
                company: "Acme",
                phone: "1234567890",
                line1: "123 Main St",
                line2: "street",
                line3: "south",
                city: "New York",
                state_code: "NY",
                state: "New York",
                country: "US",
                zip: "10001",
                validation_status: "valid",
                object: "shipping_address",
              },
              customer_notes: "",
              site_details_at_creation: {
                timezone: "Asia/Calcutta",
              },
            },
          ],

          unbilled_charges: [
            {
              amount: 500,
              currency_code: "USD",
              customer_id: "__test__5SK2lmRmS627Arv5X",
              date_from: 1517483456,
              date_to: 1517483456,
              deleted: false,
              description: "SSL Charge USD Monthly",
              discount_amount: 0,
              entity_id: "ssl-charge-USD",
              entity_type: "charge_item_price",
              id: "li___test__5SK2lmRmS627B3A5f",
              is_voided: false,
              object: "unbilled_charge",
              pricing_model: "flat_fee",
              quantity: 1,
              subscription_id: "__test__5SK2lmRmS627AvF5Z",
              unit_amount: 500,
            },
          ],
        };
        return GenerateSchema({
          ...dd,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};

        const unflattened = unflattenObject(payload);
        const cleanedPayload = removeEmpty(unflattened);

        // 🔹 Normalize coupon_ids
        if (cleanedPayload.coupon_ids !== undefined) {
          const normalizedCoupons = normalizeCouponIds(cleanedPayload.coupon_ids);

          if (normalizedCoupons) {
            cleanedPayload.coupon_ids = normalizedCoupons;
          } else {
            delete cleanedPayload.coupon_ids;
          }
        }

        const subscriptionId = cleanedPayload.subscription_id;

        if (!subscriptionId) {
          throw new Error("subscription_id is required");
        }

        delete cleanedPayload.subscription_id;

        const endpoint: any = `subscriptions/${subscriptionId}/update_for_items`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, cleanedPayload, {
          arrayObjectFields: ["subscription_items", "discounts", "item_tiers"],
          objectFields: [
            "shipping_address",
            "card",
            "payment_method",
            "payment_intent",
            "billing_address",
            "statement_descriptor",
            "customer",
            "contract_term",
            "billing_override",
          ],
        });

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Update Subscription For Items");
      }
    },
  }, //done ///hint
  /////////////////////

  change_term_end: {
    id: "change_term_end",
    name: "Change Subscription Term End",
    title: "Change Subscription Term End Date",
    subtitle: "Update when the current subscription term ends",
    description:
      "Modify the end date of an existing subscription’s current billing term. This can be used to extend or shorten the subscription period before renewal.",

    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    input_schema: {
      fields: async (context: AppContext) => {
        return [
          {
            name: "subscription_id",
            label: "Subscription ID",
            type: "string",
            control_type: "text",
            optional: false,
          },
          {
            name: "term_ends_at",
            label: "Term Ends At",
            type: "string",
            control_type: "text",
            optional: false,
            hint: "timestamp(UTC) in seconds",
          },
          {
            name: "prorate",
            label: "Prorate",
            type: "boolean",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "True", value: "true" },

              { label: "False", value: "false" },
            ],
          },
          {
            name: "invoice_immediately",
            label: "Invoice Immediately",
            type: "boolean",
            control_type: "select",
            optional: true,
            pick_list: [
              { label: "True", value: "true" },

              { label: "False", value: "false" },
            ],
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "subscriptions");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: subscriptions`);
        }

        // Create a structured response schema
        const subscriptionData = deepMergeAll(result.data.list);
        const dd = {
          ...subscriptionData,
          invoice: {
            id: "68",
            customer_id: "6obDfVBMs4gSP5C",
            subscription_id: "gHkHVBNrH6wDEx",
            recurring: true,
            status: "paid",
            date: 1771237317,
            due_date: 1771237317,
            net_term_days: 0,
            po_number: "ak24",
            price_type: "tax_exclusive",
            exchange_rate: 1,
            total: 63375,
            amount_due: 0,
            amount_adjusted: 0,
            amount_paid: 63375,
            paid_at: 1771237317,
            write_off_amount: 0,
            credits_applied: 0,
            updated_at: 1771237317,
            resource_version: 1771237317469,
            deleted: false,
            object: "invoice",
            first_invoice: true,
            amount_to_collect: 0,
            round_off_amount: 0,
            new_sales_amount: 63375,
            has_advance_charges: true,
            currency_code: "INR",
            base_currency_code: "INR",
            generated_at: 1771237317,
            is_gifted: false,
            term_finalized: true,
            channel: "web",
            tax: 0,
            line_items: [
              {
                id: "li_gHkHVBNrH8wDF0",
                date_from: 1783641600,
                date_to: 1815177600,
                unit_amount: 169000,
                quantity: 1,
                amount: 169000,
                pricing_model: "flat_fee",
                is_taxed: false,
                tax_amount: 0,
                object: "line_item",
                subscription_id: "gHkHVBNrH6wDEx",
                customer_id: "6obDfVBMs4gSP5C",
                description: "Enterprise Suite Annual",
                entity_type: "plan_item_price",
                entity_id: "cbdemo_enterprise-suite-annual",
                tax_exempt_reason: "tax_not_configured",
                discount_amount: 105625,
                item_level_discount_amount: 0,
              },
            ],
            discounts: [
              {
                object: "discount",
                entity_type: "document_level_coupon",
                description: "Annual Discount",
                amount: 42250,
                entity_id: "cbdemo_yearlyspecial",
                discount_percentage: 25,
                discount_type: "percentage",
              },
              {
                object: "discount",
                entity_type: "document_level_discount",
                description: "50% off",
                amount: 63375,
                entity_id: "gHkHVBNrH70DEy",
                discount_percentage: 50,
                discount_type: "percentage",
              },
            ],
            line_item_discounts: [
              {
                object: "line_item_discount",
                line_item_id: "li_gHkHVBNrH8wDF0",
                discount_type: "document_level_coupon",
                discount_amount: 42250,
                coupon_id: "cbdemo_yearlyspecial",
                entity_id: "cbdemo_yearlyspecial",
              },
              {
                object: "line_item_discount",
                line_item_id: "li_gHkHVBNrH8wDF0",
                discount_type: "document_level_discount",
                discount_amount: 63375,
                coupon_id: "gHkHVBNrH70DEy",
                entity_id: "gHkHVBNrH70DEy",
              },
            ],
            sub_total: 169000,
            linked_payments: [
              {
                txn_id: "txn_gHkHVBNrHAxDF3",
                applied_amount: 63375,
                applied_at: 1771237317,
                txn_status: "success",
                txn_date: 1771237317,
                txn_amount: 63375,
              },
            ],
            applied_credits: [],
            reference_transactions: [
              {
                txn_id: "txn_gHkHVBNrHAxDF3",
                applied_amount: 63375,
                applied_at: 1771237317,
                txn_type: "payment",
                txn_status: "success",
                txn_date: 1771237317,
                txn_amount: 63375,
              },
            ],
            adjustment_credit_notes: [],
            issued_credit_notes: [],
            linked_orders: [],
            dunning_attempts: [],
            billing_address: {
              first_name: "Abdul",
              last_name: "Mannan",
              email: "mo@test.com",
              company: "dko",
              phone: "2",
              line1: "2",
              line2: "teo",
              line3: "one",
              city: "New York",
              state_code: "NY",
              state: "New York",
              country: "US",
              zip: "10001",
              validation_status: "not_validated",
              object: "billing_address",
            },
            shipping_address: {
              first_name: "one",
              last_name: "one one",
              email: "john@example.com",
              company: "Acme",
              phone: "1234567890",
              line1: "123 Main St",
              line2: "street",
              line3: "south",
              city: "New York",
              state_code: "NY",
              state: "New York",
              country: "US",
              zip: "10001",
              validation_status: "valid",
              object: "shipping_address",
            },
            notes: [
              {
                note: "Sample invoice notes",
                entity_type: "subscription",
                entity_id: "gHkHVBNrH6wDEx",
              },
              {
                note: "the sample notes of the phoen",
                entity_type: "customer",
                entity_id: "6obDfVBMs4gSP5C",
              },
            ],
            site_details_at_creation: {
              timezone: "Asia/Calcutta",
            },
          },
          credit_notes: [
            {
              id: "TEST-CN-9",
              customer_id: "6obDfVBMs4gSP5C",
              subscription_id: "gHkHVBNrH6wDEx",
              reference_invoice_id: "68",
              type: "refundable",
              reason_code: "subscription_change",
              status: "refund_due",
              date: 1771239508,
              price_type: "tax_exclusive",
              exchange_rate: 1,
              total: 63375,
              amount_allocated: 0,
              amount_refunded: 0,
              amount_available: 63375,
              generated_at: 1771239508,
              updated_at: 1771239508,
              channel: "web",
              resource_version: 1771239508476,
              deleted: false,
              object: "credit_note",
              create_reason_code: "Subscription Change",
              currency_code: "INR",
              round_off_amount: 0,
              fractional_correction: 0,
              base_currency_code: "INR",
              sub_total: 169000,
              line_items: [
                {
                  id: "li_16Blz7VBO0T9FIeV",
                  date_from: 1783641600,
                  date_to: 1815177600,
                  unit_amount: 169000,
                  quantity: 1,
                  amount: 169000,
                  pricing_model: "flat_fee",
                  is_taxed: false,
                  tax_amount: 0,
                  object: "line_item",
                  subscription_id: "gHkHVBNrH6wDEx",
                  customer_id: "6obDfVBMs4gSP5C",
                  description: "Enterprise Suite Annual - Prorated Credits for 10-Jul-2026 - 10-Jul-2027",
                  entity_type: "plan_item_price",
                  entity_id: "cbdemo_enterprise-suite-annual",
                  reference_line_item_id: "li_gHkHVBNrH8wDF0",
                  tax_exempt_reason: "tax_not_configured",
                  discount_amount: 105625,
                  item_level_discount_amount: 0,
                },
              ],
              discounts: [
                {
                  object: "discount",
                  entity_type: "document_level_coupon",
                  description: "Annual Discount",
                  amount: 42250,
                  entity_id: "cbdemo_yearlyspecial",
                  discount_percentage: 25,
                  discount_type: "percentage",
                },
                {
                  object: "discount",
                  entity_type: "document_level_discount",
                  description: "50% off",
                  amount: 63375,
                  entity_id: "gHkHVBNrH70DEy",
                  discount_percentage: 50,
                  discount_type: "percentage",
                },
              ],
              taxes: [],
              line_item_taxes: [],
              line_item_discounts: [
                {
                  object: "line_item_discount",
                  line_item_id: "li_16Blz7VBO0T9FIeV",
                  discount_type: "document_level_coupon",
                  discount_amount: 42250,
                  coupon_id: "cbdemo_yearlyspecial",
                  entity_id: "cbdemo_yearlyspecial",
                },
                {
                  object: "line_item_discount",
                  line_item_id: "li_16Blz7VBO0T9FIeV",
                  discount_type: "document_level_discount",
                  discount_amount: 63375,
                  coupon_id: "gHkHVBNrH70DEy",
                  entity_id: "gHkHVBNrH70DEy",
                },
              ],
              linked_refunds: [],
              allocations: [],
              billing_address: {
                first_name: "Abdul",
                last_name: "Mannan",
                email: "mo@test.com",
                company: "dko",
                phone: "2",
                line1: "2",
                line2: "teo",
                line3: "one",
                city: "New York",
                state_code: "NY",
                state: "New York",
                country: "US",
                zip: "10001",
                validation_status: "not_validated",
                object: "billing_address",
              },
              shipping_address: {
                first_name: "one",
                last_name: "one one",
                email: "john@example.com",
                company: "Acme",
                phone: "1234567890",
                line1: "123 Main St",
                line2: "street",
                line3: "south",
                city: "New York",
                state_code: "NY",
                state: "New York",
                country: "US",
                zip: "10001",
                validation_status: "valid",
                object: "shipping_address",
              },
              customer_notes: "",
              site_details_at_creation: {
                timezone: "Asia/Calcutta",
              },
            },
          ],

          unbilled_charges: [
            {
              amount: 500,
              currency_code: "USD",
              customer_id: "__test__5SK2lmRmS627Arv5X",
              date_from: 1517483456,
              date_to: 1517483456,
              deleted: false,
              description: "SSL Charge USD Monthly",
              discount_amount: 0,
              entity_id: "ssl-charge-USD",
              entity_type: "charge_item_price",
              id: "li___test__5SK2lmRmS627B3A5f",
              is_voided: false,
              object: "unbilled_charge",
              pricing_model: "flat_fee",
              quantity: 1,
              subscription_id: "__test__5SK2lmRmS627AvF5Z",
              unit_amount: 500,
            },
          ],
        };
        return GenerateSchema({
          ...dd,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { subscription_id, ...body } = context.payload.data || {};

        // 🧱 Validate input
        if (!subscription_id) {
          return {
            statusCode: 400,
            data: { error: "Subscription ID is required." },
          };
        }

        // 📡 Call Chargebee API
        const result: any = await makeChargebeeRequest(
          context,
          "POST",
          `subscriptions/${subscription_id}/change_term_end`,
          body // send remaining fields as payload
        );

        // ❌ Handle API error response
        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        // ✅ Success response
        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Change Subscription Term End");
      }
    },
  },
  record_refund_for_an_invoice: {
    id: "record_refund_for_an_invoice",
    name: "Record Refund for Invoice",
    title: "Record Refund for an Invoice",
    subtitle: "Issue a refund against an existing invoice",
    description:
      "Record a refund for a paid invoice, including details such as refund amount, payment method, and credit note information.",

    display_priority: 2,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          credit_note: {
            id: "TEST-CN-11",
            customer_id: "6obDfVBMs4gSP5C",
            subscription_id: "16Blz7VBO1rSbK4y",
            reference_invoice_id: "70",
            type: "refundable",
            reason_code: "chargeback",
            status: "refunded",
            date: 1771336900,
            price_type: "tax_exclusive",
            exchange_rate: 1,
            total: 1,
            amount_allocated: 0,
            amount_refunded: 1,
            amount_available: 0,
            refunded_at: 1771303676,
            generated_at: 1771303676,
            updated_at: 1771303676,
            channel: "web",
            resource_version: 1771303676353,
            deleted: false,
            object: "credit_note",
            create_reason_code: "Chargeback",
            currency_code: "INR",
            round_off_amount: 0,
            fractional_correction: 0,
            base_currency_code: "INR",
            sub_total: 1,
            line_items: [
              {
                id: "li_6okEWVBSLi9D3T4",
                date_from: 1771336900,
                date_to: 1771336900,
                unit_amount: 1,
                quantity: 1,
                amount: 1,
                pricing_model: "flat_fee",
                is_taxed: false,
                tax_amount: 0,
                object: "line_item",
                subscription_id: "16Blz7VBO1rSbK4y",
                customer_id: "6obDfVBMs4gSP5C",
                description: "Enterprise Suite Monthly - Prorated Charges",
                entity_type: "plan_item_price",
                entity_id: "cbdemo_enterprise-suite-monthly",
                reference_line_item_id: "li_16BfJjVBSJaDS22Y",
                tax_exempt_reason: "tax_not_configured",
                discount_amount: 0,
                item_level_discount_amount: 0,
              },
            ],
            taxes: [],
            line_item_taxes: [],
            line_item_discounts: [],
            linked_refunds: [
              {
                applied_amount: 1,
                applied_at: 1771303676,
                txn_id: "txn_6okEWVBSLi8o3T2",
                txn_status: "success",
                txn_date: 1771336900,
                txn_amount: 1,
              },
            ],
            allocations: [],
            billing_address: {
              first_name: "update",
              last_name: "update",
              email: "updateupdate@update.vo",
              company: "update",
              line1: "update",
              line2: "update",
              line3: "update",
              validation_status: "not_validated",
              object: "billing_address",
            },
            customer_notes: "samplm commetn",
            site_details_at_creation: {
              timezone: "Asia/Calcutta",
            },
          },
          invoice: {
            adjustment_credit_notes: {},
            amount_adjusted: 0,
            amount_due: 0,
            amount_paid: 500,
            amount_to_collect: 0,
            applied_credits: {},
            base_currency_code: "USD",
            billing_address: {
              first_name: "John",
              last_name: "Mathew",
              object: "billing_address",
              validation_status: "not_validated",
            },
            credits_applied: 0,
            currency_code: "USD",
            customer_id: "__test__8asyKSOcTK1x2z",
            date: 1517490273,
            deleted: false,
            due_date: 1517490273,
            dunning_attempts: {},
            exchange_rate: 1,
            first_invoice: true,
            has_advance_charges: false,
            id: "__demo_inv__13",
            is_gifted: false,
            issued_credit_notes: [
              {
                cn_create_reason_code: "Other",
                cn_date: 1517490274,
                cn_id: "__demo_cn__3",
                cn_reason_code: "other",
                cn_status: "refunded",
                cn_total: 100,
              },
            ],
            line_items: [
              {
                amount: 500,
                customer_id: "__test__8asyKSOcTK1x2z",
                date_from: 1517490273,
                date_to: 1517490273,
                description: "SSL Charge USD Monthly",
                discount_amount: 0,
                entity_id: "ssl-charge-USD",
                entity_type: "charge_item_price",
                id: "li___test__8asyKSOcTK6f37",
                is_taxed: false,
                item_level_discount_amount: 0,
                object: "line_item",
                pricing_model: "flat_fee",
                quantity: 1,
                tax_amount: 0,
                tax_exempt_reason: "tax_not_configured",
                unit_amount: 500,
              },
            ],
            linked_orders: {},
            linked_payments: [
              {
                applied_amount: 500,
                applied_at: 1517490274,
                txn_amount: 500,
                txn_date: 1517490274,
                txn_id: "txn___test__8asyKSOcTKA438",
                txn_status: "success",
              },
            ],
            net_term_days: 0,
            new_sales_amount: 500,
            object: "invoice",
            paid_at: 1517490274,
            price_type: "tax_exclusive",
            recurring: false,
            resource_version: 1517490274233,
            round_off_amount: 0,
            status: "paid",
            sub_total: 500,
            tax: 0,
            term_finalized: true,
            total: 500,
            updated_at: 1517490274,
            write_off_amount: 0,
          },
          transaction: {
            amount: 100,
            base_currency_code: "USD",
            currency_code: "USD",
            customer_id: "__test__8asyKSOcTK1x2z",
            date: 1517490274,
            deleted: false,
            exchange_rate: 1,
            gateway: "not_applicable",
            id: "txn___test__8asyKSOcTKBP3D",
            linked_credit_notes: [
              {
                applied_amount: 100,
                applied_at: 1517490274,
                cn_create_reason_code: "Other",
                cn_date: 1517490274,
                cn_id: "__demo_cn__3",
                cn_reason_code: "other",
                cn_reference_invoice_id: "__demo_inv__13",
                cn_status: "refunded",
                cn_total: 100,
              },
            ],
            object: "transaction",
            payment_method: "bank_transfer",
            resource_version: 1517490274235,
            status: "success",
            type: "refund",
            updated_at: 1517490274,
          },
        };
        return GenerateSchema(data);
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const chargebeePayload = {
          /*
        Core Item Details
        */
          invoice_id: "item_001", //required
          comment: "Pro Plan", //required
          customer_notes: "plan", //required

          /*
        Bundle Configuration
        */
          transaction: {
            amount: "fixed",
            payment_method: "",
            reference_number: "",
            custom_payment_method_id: "",
            date: "",
          },

          /*
        Bundle Items
        */
          credit_note: {
            reason_code: "addon_support",
            create_reason_code: "addon",
          },
        };

        const options: any = {
          "transaction:payment_method": [
            { label: "Cash", value: "cash" },
            { label: "Check", value: "check" },
            { label: "Charge Back", value: "chargeback" },
            { label: "Bank Transfer", value: "bank_transfer" },
            { label: "Other", value: "other" },
            { label: "Csutom ", value: "custom" },
          ],

          "credit_note:reason_code": [
            { label: "Charge Back", value: "chargeback" },
            {
              label: "Product Unsatisfactory",
              value: "product_unsatisfactory",
            },
            {
              label: "Service Unsatisfactory",
              value: "service_unsatisfactory",
            },
            { label: "Order Change", value: "order_change" },
            { label: "Order Cancellation", value: "order_cancellation" },
            { label: "Waiver", value: "waiver" },
            { label: "Other", value: "other" },
          ],
        };

        const required = ["invoice_id"];

        const flattened = flattenAndReplace(chargebeePayload);
        const hint = {
          "transaction:date": "timestamp(UTC) in seconds",
        };
        return GenerateSchema(
          flattened,
          required,
          options,
          {
            invoice_id: "Invoice ID",
          },
          hint
        );
      },
    },

    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};

        const unflattened = unflattenObject(payload);
        const cleanedPayload = removeEmpty(unflattened);

        const invoiceID = cleanedPayload.invoice_id;

        if (!invoiceID) {
          throw new Error("invoice is required");
        }

        delete cleanedPayload.invoice_id;

        const endpoint: any = `invoices/${invoiceID}/record_refund`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, cleanedPayload, {
          objectFields: ["transaction", "credit_note"],
        });

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Create Subscription For Items");
      }
    },
  },
  collect_payment_for_an_invoice: {
    id: "collect_payment_for_an_invoice",
    name: "Collect Payment for Invoice",
    title: "Collect Payment for Invoice",
    subtitle: "Charge the customer for an existing invoice",
    description: "Attempts to collect payment for an unpaid invoice using the customer's payment method.",

    display_priority: 2,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          invoice: {
            adjustment_credit_notes: {},
            amount_adjusted: 0,
            amount_due: 0,
            amount_paid: 500,
            amount_to_collect: 0,
            applied_credits: {},
            base_currency_code: "USD",
            billing_address: {
              first_name: "John",
              last_name: "Mathew",
              object: "billing_address",
              validation_status: "not_validated",
            },
            credits_applied: 0,
            currency_code: "USD",
            customer_id: "__test__8asyKSOcTK1x2z",
            date: 1517490273,
            deleted: false,
            due_date: 1517490273,
            dunning_attempts: {},
            exchange_rate: 1,
            first_invoice: true,
            has_advance_charges: false,
            id: "__demo_inv__13",
            is_gifted: false,
            issued_credit_notes: [
              {
                cn_create_reason_code: "Other",
                cn_date: 1517490274,
                cn_id: "__demo_cn__3",
                cn_reason_code: "other",
                cn_status: "refunded",
                cn_total: 100,
              },
            ],
            line_items: [
              {
                amount: 500,
                customer_id: "__test__8asyKSOcTK1x2z",
                date_from: 1517490273,
                date_to: 1517490273,
                description: "SSL Charge USD Monthly",
                discount_amount: 0,
                entity_id: "ssl-charge-USD",
                entity_type: "charge_item_price",
                id: "li___test__8asyKSOcTK6f37",
                is_taxed: false,
                item_level_discount_amount: 0,
                object: "line_item",
                pricing_model: "flat_fee",
                quantity: 1,
                tax_amount: 0,
                tax_exempt_reason: "tax_not_configured",
                unit_amount: 500,
              },
            ],
            linked_orders: {},
            linked_payments: [
              {
                applied_amount: 500,
                applied_at: 1517490274,
                txn_amount: 500,
                txn_date: 1517490274,
                txn_id: "txn___test__8asyKSOcTKA438",
                txn_status: "success",
              },
            ],
            net_term_days: 0,
            new_sales_amount: 500,
            object: "invoice",
            paid_at: 1517490274,
            price_type: "tax_exclusive",
            recurring: false,
            resource_version: 1517490274233,
            round_off_amount: 0,
            status: "paid",
            sub_total: 500,
            tax: 0,
            term_finalized: true,
            total: 500,
            updated_at: 1517490274,
            write_off_amount: 0,
          },
          transaction: {
            amount: 100,
            base_currency_code: "USD",
            currency_code: "USD",
            customer_id: "__test__8asyKSOcTK1x2z",
            date: 1517490274,
            deleted: false,
            exchange_rate: 1,
            gateway: "not_applicable",
            id: "txn___test__8asyKSOcTKBP3D",
            linked_credit_notes: [
              {
                applied_amount: 100,
                applied_at: 1517490274,
                cn_create_reason_code: "Other",
                cn_date: 1517490274,
                cn_id: "__demo_cn__3",
                cn_reason_code: "other",
                cn_reference_invoice_id: "__demo_inv__13",
                cn_status: "refunded",
                cn_total: 100,
              },
            ],
            object: "transaction",
            payment_method: "bank_transfer",
            resource_version: 1517490274235,
            status: "success",
            type: "refund",
            updated_at: 1517490274,
          },
        };
        return GenerateSchema(data);
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          invoice_id: "", // invoice_id (required)
          authorization_transaction_id: "",
          payment_source_id: "", //
          comment: "",
          payment_initiator: "",
          amount: "",
        };

        const options = {
          payment_source_id: await getAllPaymentSources(context),
          payment_initiator: [
            { label: "Customer", value: "customer" },
            { label: "Merchant", value: "merchant" },
          ],
        };

        const required = ["invoice_id"];

        const flattened = flattenAndReplace(payload);

        return GenerateSchema(flattened, required, options, {
          invoice_id: "Invoice ID",
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};

        const unflattened = unflattenObject(payload);
        const cleanedPayload = removeEmpty(unflattened);

        const invoiceID = cleanedPayload.invoice_id;

        if (!invoiceID) {
          throw new Error("Invoice ID is required");
        }

        delete cleanedPayload.invoice_id;

        const endpoint = `invoices/${invoiceID}/collect_payment`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, cleanedPayload);

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Collect Payment for Invoice");
      }
    },
  },

  record_invoice_payment: {
    id: "record_invoice_payment",
    name: "Record Invoice Payment",
    title: "Record Invoice Payment",
    subtitle: "Manually record a payment for an invoice",
    description: "Records an offline payment such as cash, check, or bank transfer for an existing invoice.",

    display_priority: 2,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          invoice: {
            adjustment_credit_notes: {},
            amount_adjusted: 0,
            amount_due: 0,
            amount_paid: 500,
            amount_to_collect: 0,
            applied_credits: {},
            base_currency_code: "USD",
            billing_address: {
              first_name: "John",
              last_name: "Mathew",
              object: "billing_address",
              validation_status: "not_validated",
            },
            credits_applied: 0,
            currency_code: "USD",
            customer_id: "__test__8asyKSOcTK1x2z",
            date: 1517490273,
            deleted: false,
            due_date: 1517490273,
            dunning_attempts: {},
            exchange_rate: 1,
            first_invoice: true,
            has_advance_charges: false,
            id: "__demo_inv__13",
            is_gifted: false,
            issued_credit_notes: [
              {
                cn_create_reason_code: "Other",
                cn_date: 1517490274,
                cn_id: "__demo_cn__3",
                cn_reason_code: "other",
                cn_status: "refunded",
                cn_total: 100,
              },
            ],
            line_items: [
              {
                amount: 500,
                customer_id: "__test__8asyKSOcTK1x2z",
                date_from: 1517490273,
                date_to: 1517490273,
                description: "SSL Charge USD Monthly",
                discount_amount: 0,
                entity_id: "ssl-charge-USD",
                entity_type: "charge_item_price",
                id: "li___test__8asyKSOcTK6f37",
                is_taxed: false,
                item_level_discount_amount: 0,
                object: "line_item",
                pricing_model: "flat_fee",
                quantity: 1,
                tax_amount: 0,
                tax_exempt_reason: "tax_not_configured",
                unit_amount: 500,
              },
            ],
            linked_orders: {},
            linked_payments: [
              {
                applied_amount: 500,
                applied_at: 1517490274,
                txn_amount: 500,
                txn_date: 1517490274,
                txn_id: "txn___test__8asyKSOcTKA438",
                txn_status: "success",
              },
            ],
            net_term_days: 0,
            new_sales_amount: 500,
            object: "invoice",
            paid_at: 1517490274,
            price_type: "tax_exclusive",
            recurring: false,
            resource_version: 1517490274233,
            round_off_amount: 0,
            status: "paid",
            sub_total: 500,
            tax: 0,
            term_finalized: true,
            total: 500,
            updated_at: 1517490274,
            write_off_amount: 0,
          },
          transaction: {
            amount: 100,
            base_currency_code: "USD",
            currency_code: "USD",
            customer_id: "__test__8asyKSOcTK1x2z",
            date: 1517490274,
            deleted: false,
            exchange_rate: 1,
            gateway: "not_applicable",
            id: "txn___test__8asyKSOcTKBP3D",
            linked_credit_notes: [
              {
                applied_amount: 100,
                applied_at: 1517490274,
                cn_create_reason_code: "Other",
                cn_date: 1517490274,
                cn_id: "__demo_cn__3",
                cn_reason_code: "other",
                cn_reference_invoice_id: "__demo_inv__13",
                cn_status: "refunded",
                cn_total: 100,
              },
            ],
            object: "transaction",
            payment_method: "bank_transfer",
            resource_version: 1517490274235,
            status: "success",
            type: "refund",
            updated_at: 1517490274,
          },
        };
        return GenerateSchema(data);
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          invoice_id: "", // invoice_id (required)
          comment: "",
          transaction: {
            amount: "",
            payment_method: "",
            reference_number: "",
            custom_payment_method_id: "",
            id_at_gateway: "",
            status: "",
            error_code: "",
            error_text: "",
            date: "",
          },
        };

        const options = {
          "transaction:payment_method": [
            { label: "Cash", value: "cash" },
            { label: "Check", value: "check" },
            { label: "Bank Transfer", value: "bank_transfer" },
            { label: "Custom", value: "custom" },
            { label: "Other", value: "other" },
          ],
          "transaction:status": [
            { label: "Success", value: "success" },
            { label: "Failure", value: "chefailureck" },
            { label: "late_failure", value: "late_failure" },
          ],
        };

        const required = ["invoice_id"];

        const flattened = flattenAndReplace(payload);
        const hint = {
          "transaction:date": "timestamp(UTC) in seconds",
        };
        return GenerateSchema(
          flattened,
          required,
          options,
          {
            invoice_id: "Invoice ID",
          },
          hint
        );
      },
    },

    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};

        const unflattened = unflattenObject(payload);
        const cleanedPayload = removeEmpty(unflattened);

        const invoiceID = cleanedPayload.invoice_id;

        if (!invoiceID) {
          throw new Error("Invoice ID is required");
        }

        delete cleanedPayload.invoice_id;

        const endpoint = `invoices/${invoiceID}/record_payment`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, cleanedPayload, {
          objectFields: ["transaction"],
        });

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Record Invoice Payment");
      }
    },
  },
  add_promotional_credits: {
    id: "add_promotional_credits",
    name: "Add Promotional Credits",
    title: "Add Promotional Credits to Customer",
    subtitle: "Increase a customer's promotional credit balance",
    description: "Adds promotional credits to a customer’s account, which can be used to offset future invoices.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    cursor_enabled: false,
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          customer_id: "", // invoice_id (required)
          amount: "",
          amount_in_decimal: "",
          currency_code: "",
          description: "",
          credit_type: "",
          reference: "",
        };

        const options = {
          credit_type: [
            { label: "Loyalty Credits", value: "loyalty_credits" },
            { label: "Referral", value: "referral_rewards" },
            { label: "General", value: "general" },
          ],
        };

        const required = ["customer_id", "description"];

        const flattened = flattenAndReplace(payload);
        const hint = {
          currency_code: "required if Multicurrency is enabled",
        };
        return GenerateSchema(
          flattened,
          required,
          options,
          {
            customer_id: "Customer ID",
          },
          hint
        );
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          customer: {
            allow_direct_debit: false,
            auto_collection: "on",
            balances: [
              {
                balance_currency_code: "USD",
                currency_code: "USD",
                excess_payments: 0,
                object: "customer_balance",
                promotional_credits: 100,
                refundable_credits: 0,
                unbilled_charges: 0,
              },
            ],
            card_status: "no_card",
            created_at: 1517501388,
            deleted: false,
            excess_payments: 0,
            first_name: "Mikel",
            id: "__test__KyVnHhSBWStxi4s",
            last_name: "Fox",
            net_term_days: 0,
            object: "customer",
            pii_cleared: "active",
            preferred_currency_code: "USD",
            promotional_credits: 100,
            refundable_credits: 0,
            resource_version: 1517501388000,
            taxability: "taxable",
            unbilled_charges: 0,
            updated_at: 1517501388,
          },
          promotional_credit: {
            amount: 100,
            closing_balance: 100,
            created_at: 1517501388,
            credit_type: "general",
            amount_in_decimal: "",
            reference: "",
            done_by: "",
            business_entity_id: ",",
            currency_code: "USD",
            customer_id: "__test__KyVnHhSBWStxi4s",
            description: "add promotional credits",
            id: "pc___test__KyVnHhSBWStz44u",
            object: "promotional_credit",
            type: "increment",
          },
        };
        return GenerateSchema(data);
      },
    },
    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};
        const { customer_id, ...body } = payload;

        if (!customer_id) {
          return {
            statusCode: 400,
            data: { error: "Customer ID is required." },
          };
        }

        const endpoint = `promotional_credits/add`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, payload);

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return { statusCode: result.statusCode, data: result.data };
      } catch (err: any) {
        return handleActionError(err, context, "Add Promotional Credits");
      }
    },
  },
  deduct_promotional_credits: {
    id: "deduct_promotional_credits",
    name: "Deduct Promotional Credits",
    title: "Deduct Promotional Credits from Customer",
    subtitle: "Reduce a customer's promotional credit balance",
    description:
      "Deducts promotional credits from a customer’s balance, typically used to reverse credits or adjust account balances.",

    display_priority: 2,

    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          customer: {
            allow_direct_debit: false,
            auto_collection: "on",
            balances: [
              {
                balance_currency_code: "USD",
                currency_code: "USD",
                excess_payments: 0,
                object: "customer_balance",
                promotional_credits: 100,
                refundable_credits: 0,
                unbilled_charges: 0,
              },
            ],
            card_status: "no_card",
            created_at: 1517501388,
            deleted: false,
            excess_payments: 0,
            first_name: "Mikel",
            id: "__test__KyVnHhSBWStxi4s",
            last_name: "Fox",
            net_term_days: 0,
            object: "customer",
            pii_cleared: "active",
            preferred_currency_code: "USD",
            promotional_credits: 100,
            refundable_credits: 0,
            resource_version: 1517501388000,
            taxability: "taxable",
            unbilled_charges: 0,
            updated_at: 1517501388,
          },
          promotional_credit: {
            amount: 100,
            closing_balance: 100,
            created_at: 1517501388,
            credit_type: "general",
            currency_code: "USD",
            customer_id: "__test__KyVnHhSBWStxi4s",
            description: "add promotional credits",
            done_by: "full_access_key_v1",
            id: "pc___test__KyVnHhSBWStz44u",
            object: "promotional_credit",
            type: "increment",
          },
        };
        return GenerateSchema(data);
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          customer_id: "", // invoice_id (required)
          amount: "",
          amount_in_decimal: "",
          currency_code: "",
          description: "",
          credit_type: "",
          reference: "",
        };

        const options = {
          credit_type: [
            { label: "Loyalty Credits", value: "loyalty_credits" },
            { label: "Referral", value: "referral_rewards" },
            { label: "General", value: "general" },
          ],
        };

        const required = ["customer_id", "description"];

        const flattened = flattenAndReplace(payload);
        const hint = {
          currency_code: "required if Multicurrency is enabled",
        };
        return GenerateSchema(
          flattened,
          required,
          options,
          {
            customer_id: "Customer ID",
          },
          hint
        );
      },
    },
    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};
        const { customer_id, ...body } = payload;

        if (!customer_id) {
          return {
            statusCode: 400,
            data: { error: "Customer ID is required." },
          };
        }

        const endpoint = `promotional_credits/deduct`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, payload);

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return { statusCode: result.statusCode, data: result.data };
      } catch (err: any) {
        return handleActionError(err, context, "Deduct Promotional Credits");
      }
    },
  },

  retrieve_promotional_credits: {
    id: "retrieve_promotional_credits",
    name: "Find Promotional Credits",
    title: "Retrieve Promotional Credits",
    subtitle: "View a customer's promotional credit balance",
    description: "Retrieves the promotional credit details and balance associated with a specific customer.",

    display_priority: 3,
    input_schema: {
      fields: async () => [
        {
          name: "account_credit_id",
          label: "Account Credit ID",
          type: "string",
          optional: false,
        },
      ],
    },
    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};
        const { account_credit_id } = payload;

        if (!account_credit_id) {
          return {
            statusCode: 400,
            data: { error: "Customer ID is required." },
          };
        }

        const endpoint = `promotional_credits/${account_credit_id}`;

        const result = await makeChargebeeRequest(context, "GET", endpoint);
        if (result.data?.error) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: { ...result.data, dataFound: true },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Retrieve Promotional Credits");
      }
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          promotional_credit: {
            amount: 100,
            closing_balance: 100,
            created_at: 1517501388,
            credit_type: "general",
            currency_code: "USD",
            customer_id: "__test__KyVnHhSBWStxi4s",
            description: "add promotional credits",
            done_by: "full_access_key_v1",
            id: "pc___test__KyVnHhSBWStz44u",
            object: "promotional_credit",
            type: "increment",
          },
          dataFound: "true",
        };
        return GenerateSchema(data);
      },
    },
  },
  set_promotional_credits: {
    id: "set_promotional_credits",
    name: "Set Promotional Credits",
    title: "Set Promotional Credit Balance",
    subtitle: "Overwrite a customer's promotional credit balance",
    description:
      "Sets the promotional credit balance for a customer, replacing any existing promotional credits with a new value.",

    display_priority: 4,
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          customer_id: "", // invoice_id (required)
          amount: "",
          amount_in_decimal: "",
          currency_code: "",
          description: "",
          credit_type: "",
          reference: "",
        };

        const options = {
          credit_type: [
            { label: "Loyalty Credits", value: "loyalty_credits" },
            { label: "Referral", value: "referral_rewards" },
            { label: "General", value: "general" },
          ],
        };

        const required = ["customer_id", "description"];

        const flattened = flattenAndReplace(payload);
        const hint = {
          currency_code: "required if Multicurrency is enabled",
        };
        return GenerateSchema(
          flattened,
          required,
          options,
          {
            customer_id: "Customer ID",
          },
          hint
        );
      },
    },
    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};
        const { customer_id, ...body } = payload;

        if (!customer_id) {
          return {
            statusCode: 400,
            data: { error: "Customer ID is required." },
          };
        }

        const endpoint = `promotional_credits/set`;

        const result = await makeChargebeeRequest(context, "POST", endpoint, payload);

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return { statusCode: result.statusCode, data: result.data };
      } catch (err: any) {
        return handleActionError(err, context, "Set Promotional Credits");
      }
    },
    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          customer: {
            allow_direct_debit: false,
            auto_collection: "on",
            balances: [
              {
                balance_currency_code: "USD",
                currency_code: "USD",
                excess_payments: 0,
                object: "customer_balance",
                promotional_credits: 100,
                refundable_credits: 0,
                unbilled_charges: 0,
              },
            ],
            card_status: "no_card",
            created_at: 1517501388,
            deleted: false,
            excess_payments: 0,
            first_name: "Mikel",
            id: "__test__KyVnHhSBWStxi4s",
            last_name: "Fox",
            net_term_days: 0,
            object: "customer",
            pii_cleared: "active",
            preferred_currency_code: "USD",
            promotional_credits: 100,
            refundable_credits: 0,
            resource_version: 1517501388000,
            taxability: "taxable",
            unbilled_charges: 0,
            updated_at: 1517501388,
          },
          promotional_credit: {
            amount: 100,
            closing_balance: 100,
            created_at: 1517501388,
            credit_type: "general",
            currency_code: "USD",
            customer_id: "__test__KyVnHhSBWStxi4s",
            description: "add promotional credits",
            done_by: "full_access_key_v1",
            id: "pc___test__KyVnHhSBWStz44u",
            object: "promotional_credit",
            type: "increment",
          },
        };
        return GenerateSchema(data);
      },
    },
  },
  delete_invoice: {
    id: "delete_invoice",
    name: "Delete Invoice",
    title: "Delete an Invoice",
    subtitle: "Permanently remove a draft invoice",
    description:
      "Deletes an existing draft invoice from Chargebee. This action is irreversible and can only be performed on invoices that have not been finalized or paid.",

    display_priority: 1,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    cursor_enabled: false,
    input_schema: {
      fields: async () => [
        {
          name: "invoice_id",
          label: "Invoice ID",
          type: "string",
          optional: false,
        },
      ],
    },
    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};
        const { invoice_id } = payload;

        // 🧱 Validate input
        if (!invoice_id) {
          return {
            statusCode: 400,
            data: { error: "Invoice ID is required." },
          };
        }

        const endpoint = `invoices/${invoice_id}/delete`;

        // 📡 Call Chargebee API
        const result: any = await makeChargebeeRequest(
          context,
          "POST", // Chargebee uses POST for delete operations
          endpoint
        );

        // ❌ Handle API error
        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        // ✅ Success
        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Delete Invoice");
      }
    },
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "invoices");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: invoices`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema(data);
      },
    },
  },

  delete_coupon: {
    id: "delete_coupon",
    name: "Delete Coupon",
    title: "Delete a Coupon",
    subtitle: "Permanently remove a coupon",
    description:
      "Deletes an existing coupon from Chargebee. This action permanently removes the coupon and prevents it from being applied to future subscriptions or invoices.",

    display_priority: 1,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    cursor_enabled: false,
    input_schema: {
      fields: async () => [
        {
          name: "coupon_id",
          label: "Coupons ID",
          type: "string",
          optional: false,
        },
      ],
    },
    execute: async (context: AppContext) => {
      try {
        const payload: any = context.payload.data || {};
        const { coupon_id } = payload;

        // 🧱 Validate input
        if (!coupon_id) {
          return {
            statusCode: 400,
            data: { error: "Coupon ID is required." },
          };
        }

        const endpoint = `coupons/${coupon_id}/delete`;

        // 📡 Call Chargebee API
        const result: any = await makeChargebeeRequest(context, "POST", endpoint);

        // ❌ Handle API error
        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        // ✅ Success
        return {
          statusCode: result.statusCode,
          data: result.data.coupon,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Delete Coupon");
      }
    },
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "coupons");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: coupons`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema(data.coupon);
      },
    },
  },
  search_invoices: {
    id: "search_invoices",
    name: "Search Invoices",
    title: "Search Invoices",
    subtitle: "Retrieve invoices based on search criteria.",
    description: "Fetches a list of invoices from Chargebee using dynamic search filters.",

    display_priority: 5,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    config_fields: {
      fields: async () => [
        {
          name: "search_by",
          label: "Search By",
          type: "string",
          control_type: "select",
          optional: false,
          pick_list: [
            { label: "Invoice ID", value: "id" },
            { label: "Customer ID", value: "customer_id" },
            { label: "Subscription ID", value: "subscription_id" },
            { label: "Status", value: "status" },
          ],
        },
      ],
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const searchBy: any = context.payload.config_fields?.search_by;
        let conditionOptions: any = [];
        let label = "Search Value";

        // ID / status fields
        if (["id", "customer_id"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },

            { label: "in", value: "in" },
            { label: "not in", value: "not_in" },
          ];
        }

        // Date fields
        else if (["subscription_id"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "starts with", value: "starts_with" },
            { label: "in", value: "in" },

            { label: "is present", value: "is_present" },
            { label: "not in", value: "not_in" },
          ];
        } else if (["status"].includes(searchBy)) {
          conditionOptions = [
            { label: "is", value: "is" },
            { label: "is not", value: "is_not" },
            { label: "in", value: "in" },

            { label: "not in", value: "not_in" },
          ];
        }

        label = searchBy ? `Enter ${searchBy}` : "Search Value";

        return [
          {
            name: "condition",
            label: "Condition",
            type: "string",
            control_type: "select",
            optional: false,
            pick_list: conditionOptions,
          },
          {
            name: "search_value",
            label: label,
            type: "string",
            control_type: "text",

            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "invoices");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: invoices`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema({
          invoices: [{ ...data.invoice }],
          dataFound: true,
        });
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { search_by } = context.payload.config_fields || {};
        const { condition, search_value }: any = context.payload.data || {};

        // 🧱 Validate input
        if (!search_by || !condition || !search_value) {
          return {
            statusCode: 400,
            data: {
              error: "Search field, condition, and value are required.",
            },
          };
        }

        let allInvoices: any[] = [];
        let nextOffset: string | undefined = undefined;

        // 🌐 Pagination loop
        do {
          const queryParams = new URLSearchParams();
          queryParams.append(`${search_by}[${condition}]`, search_value);

          if (nextOffset) {
            queryParams.append("offset", nextOffset);
          }

          const queryString = queryParams.toString();

          const result: any = await makeChargebeeRequest(context, "GET", `invoices?${queryString}`);

          // ❌ API-level errors
          if (result.data?.error) {
            if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
              return {
                statusCode: 200,
                data: { dataFound: false },
              };
            }
            return result;
          }

          // 🧱 Invalid response
          if (!result.data || !result.data.list) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          if (result.data.list.length === 0) {
            return {
              statusCode: 200,
              data: { dataFound: false },
            };
          }

          // ✅ Extract invoice objects
          allInvoices = [...allInvoices, ...result.data.list.map((item: any) => item.invoice)];

          nextOffset = result.data.next_offset || undefined;
        } while (nextOffset);

        return {
          statusCode: 200,
          data: {
            invoices: allInvoices,
            dataFound: true,
          },
        };
      } catch (err: any) {
        return handleActionError(err, context, "Search Invoices");
      }
    },
  },
  retrieve_invoice_link: {
    id: "retrieve_invoice_link",
    name: "Retrieve an invoice link",
    title: "Retrieve an invoice link",
    subtitle: "Retrieve an invoice link",
    description: "Retrieve an invoice link",

    display_priority: 6,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,

    // ⭐ INPUT SCHEMA
    input_schema: {
      fields: async () => [
        {
          name: "invoice_id",
          label: "Invoice ID",
          type: "string",
          optional: false,
          hint: "Enter the ID of the invoice to retrieve as PDF.",
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const data = {
          download_url:
            "https://cb-local-downloads.s3.amazonaws.com/yourapp/invoice/__test__8asyKSOcTMNf4r.pdf?response-content-disposition=attachment%3Bfilename%3Dyourapp%2Finvoice%2F__test__8asyKSOcTMNf4r.pdf&X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20210210T130447Z&X-Amz-SignedHeaders=host&X-Amz-Expires=599&X-Amz-Credential=AKIAJI4SN7ONHAOGLOGA%2F20210210%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=dcf3b55c68ba695edded4a3d6305cb3822415601c590ad6293cfb858514078e6",
          object: "download",
          valid_till: 1612962887,
        };
        return GenerateSchema(data);
      },
    },

    // ⭐ EXECUTE FUNCTION
    execute: async (context: AppContext) => {
      try {
        const { invoice_id } = context.payload.data || {};

        // 🧱 Validate input
        if (!invoice_id) {
          return {
            statusCode: 400,
            data: { error: "Invoice ID is required." },
          };
        }

        // 🔥 Request PDF from Chargebee (raw response)
        const result: any = await makeChargebeeRequest(context, "POST", `invoices/${invoice_id}/pdf`);

        // ❌ Handle API errors
        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        // ✅ Return raw response
        return {
          statusCode: result.statusCode,
          data: result.data.download,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Retrieve Invoice PDF");
      }
    },
  },

  create_coupon_for_items: {
    id: "create_coupon_for_items",
    name: "Create Coupon",
    title: "Create Coupon for Items",
    subtitle: "Create a new coupon applicable to specific items",
    description: "Creates a coupon that can be applied to selected items, plans, or addons in Chargebee.",

    display_priority: 3,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // ⭐ INPUT SCHEMA
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          id: "coupon_001", // REQUIRED
          name: "New Year Offer", // REQUIRED
          invoice_name: "",

          discount_type: "percentage", // REQUIRED

          discount_amount: 100,
          currency_code: "",
          discount_percentage: 10,
          discount_quantity: 1,
          apply_on: "invoice_amount",

          duration_type: "forever",
          duration_month: 3,
          valid_from: "",
          valid_till: "",
          invoice_notes: "",

          included_in_mrr: true,
          period: 1,
          period_unit: "",
          max_redemptions: 100,
          status: "",
          meta_data: "",

          item_constraints: [
            {
              constraint: "",
              item_price_ids: "", //
              item_type: "plan",
            },
          ],

          item_constraint_criteria: [
            {
              item_family_ids: "", //
              item_type: "plan",
              item_price_periods: "",
              currencies: "",
            },
          ],
          coupon_constraints: [
            {
              entity_type: "", //
              type: "plan",
              value: "",
            },
          ],
        };

        const options = {
          period_unit: [
            { label: "Day", value: "day" },
            { label: "Week", value: "week" },

            { label: "month", value: "month" },
            { label: "Year", value: "year" },
          ],
          discount_type: [
            { label: "Percentage", value: "percentage" },
            { label: "Offer Quantity", value: "offer_quantity" },

            { label: "Fixed Amount", value: "fixed_amount" },
          ],

          duration_type: [
            { label: "Forever", value: "forever" },
            { label: "Limited Period", value: "limited_period" },
            { label: "One Time", value: "one_time" },
          ],
          status: [
            { label: "Active", value: "active" },
            { label: "Archived", value: "archived" },
          ],

          apply_on: [
            { label: "Invoice Amount", value: "invoice_amount" },
            { label: "Each Specified Item", value: "each_specified_item" },
          ],
          "item_constraints::0:item_price_ids": await getAllItemPrices(context),
          "item_constraints::0:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
          "item_constraints::0:constraint": [
            { label: "None", value: "none" },
            { label: "All", value: "all" },
            { label: "Specific", value: "specific" },
            { label: "Criteria", value: "criteria" },
          ],
          "item_constraint_criteria::0:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
          "item_constraint_criteria::0:item_family_ids": await getAllItemFamilies(context),
          "coupon_constraints::0:entity_type": [{ label: "Customer", value: "customer" }],
          "coupon_constraints::0:type": [
            { label: "Max Redemptions", value: "max_redemptions" },
            { label: "Unique By", value: "unique_by" },
            { label: "New Customer", value: "new_customer" },
            { label: "Existing Customer", value: "existing_customer" },
          ],
        };

        const required = ["id", "name", "apply_on"];
        const hint = {
          currency_code: "required if Multicurrency is enabled .ISO 4217 format",
          discount_percentage: " min=0.01, max=100",
          valid_from: " timestamp(UTC) in seconds",
          valid_till: "timestamp(UTC) in seconds",
          meta_data: "key value pair Json Object",
          "item_constraint_criteria::0:currencies": "ISO 4217 format. comma separated for multi values",
          "item_constraint_criteria::0:item_family_ids": "Comma separated for multi values",

          "item_constraint_criteria::0:item_price_periods":
            "Pass the item price period units for this criterion. period followed by period_units. Such as [1 day,1 week,3 month,6 month]",
          "item_constraints::0:item_price_ids": "Comma separated for multi values",
        };
        const multiselect = ["item_constraints::0:item_price_ids", "item_constraint_criteria::0:item_family_ids"];

        const flattened = flattenAndReplace(payload);

        return GenerateSchema(flattened, required, options, { id: "ID" }, hint, multiselect);
      },
    },

    // ⭐ OUTPUT SCHEMA
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "coupons");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: coupons`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema({
          ...data.coupon,
        });
      },
    },

    // ⭐ EXECUTE
    execute: async (context: AppContext) => {
      try {
        const input: any = context.payload.data || {};

        // 🔹 Unflatten + clean
        const unflatten = unflattenObject(input);
        let cleanedPayload = removeEmpty(unflatten);

        // =========================================================
        // 🔥 STEP 1 — Normalize array-like fields
        // =========================================================

        if (Array.isArray(cleanedPayload.item_constraints)) {
          cleanedPayload.item_constraints = cleanedPayload.item_constraints.map((item: any) => ({
            ...item,
            item_price_ids: normalizeCouponIds(item?.item_price_ids),
          }));
        }

        if (Array.isArray(cleanedPayload.item_constraint_criteria)) {
          cleanedPayload.item_constraint_criteria = cleanedPayload.item_constraint_criteria.map((item: any) => ({
            ...item,
            item_family_ids: normalizeCouponIds(item?.item_family_ids),
            currencies: normalizeCouponIds(item?.currencies),
            item_price_periods: normalizeCouponIds(item?.item_price_periods),
          }));
        }

        if (Array.isArray(cleanedPayload.coupon_constraints)) {
          cleanedPayload.coupon_constraints = cleanedPayload.coupon_constraints.map((item: any) => ({
            ...item,
            coupon_ids: normalizeCouponIds(item?.coupon_ids),
          }));
        }

        // =========================================================
        // 🔥 STEP 2 — Convert arrays → Chargebee bracket format
        // =========================================================

        const toBracketString = (arr?: string[]) =>
          Array.isArray(arr) && arr.length > 0 ? `[${arr.join(",")}]` : undefined;

        if (Array.isArray(cleanedPayload.item_constraints)) {
          cleanedPayload.item_constraints = cleanedPayload.item_constraints.map((item: any) => ({
            ...item,
            item_price_ids: toBracketString(item.item_price_ids),
          }));
        }

        if (Array.isArray(cleanedPayload.item_constraint_criteria)) {
          cleanedPayload.item_constraint_criteria = cleanedPayload.item_constraint_criteria.map((item: any) => ({
            ...item,
            item_family_ids: toBracketString(item.item_family_ids),
            currencies: toBracketString(item.currencies),
            item_price_periods: toBracketString(item.item_price_periods),
          }));
        }

        if (Array.isArray(cleanedPayload.coupon_constraints)) {
          cleanedPayload.coupon_constraints = cleanedPayload.coupon_constraints.map((item: any) => ({
            ...item,
            coupon_ids: toBracketString(item.coupon_ids),
          }));
        }

        // =========================================================
        // 🔥 STEP 3 — API Call
        // =========================================================

        const result: any = await makeChargebeeRequest(context, "POST", "coupons/create_for_items", cleanedPayload, {
          arrayObjectFields: ["item_constraints", "item_constraint_criteria", "coupon_constraints"],
        });

        // 🔴 Handle API errors
        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        // ✅ Success
        return {
          statusCode: result.statusCode,
          data: result.data.coupon,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Create Coupon");
      }
    },
  },
  update_coupon_for_items: {
    id: "update_coupon_for_items",
    name: "Update Coupon",
    title: "Update Coupon for Items",
    subtitle: "Modify an existing item-specific coupon",
    description: "Updates an existing coupon’s discount details, duration, or item applicability.",

    display_priority: 4,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // ⭐ INPUT SCHEMA
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const payload = {
          coupon_id: "coupon_001", // REQUIRED
          name: "New Year Offer", // REQUIRED
          invoice_name: "",

          discount_type: "percentage",

          discount_amount: 100,
          currency_code: "",
          discount_percentage: 10,
          discount_quantity: 1,
          apply_on: "invoice_amount",

          duration_type: "forever",
          duration_month: 3,
          valid_from: "",
          valid_till: "",
          invoice_notes: "",

          included_in_mrr: true,
          period: 1,
          period_unit: "",
          max_redemptions: 100,
          status: "",
          meta_data: "",

          item_constraints: [
            {
              constraint: "",
              item_price_ids: "", //
              item_type: "plan",
            },
          ],

          item_constraint_criteria: [
            {
              item_family_ids: "", //
              item_type: "plan",
              item_price_periods: "",
              currencies: "",
            },
          ],
          coupon_constraints: [
            {
              entity_type: "", //
              type: "plan",
              value: "",
            },
          ],
        };

        const options = {
          period_unit: [
            { label: "Day", value: "day" },
            { label: "Week", value: "week" },

            { label: "month", value: "month" },
            { label: "Year", value: "year" },
          ],
          discount_type: [
            { label: "Percentage", value: "percentage" },
            { label: "Offer Quantity", value: "offer_quantity" },

            { label: "Fixed Amount", value: "fixed_amount" },
          ],

          duration_type: [
            { label: "Forever", value: "forever" },
            { label: "Limited Period", value: "limited_period" },
            { label: "One Time", value: "one_time" },
          ],
          status: [
            { label: "Active", value: "active" },
            { label: "Archived", value: "archived" },
          ],

          apply_on: [
            { label: "Invoice Amount", value: "invoice_amount" },
            { label: "Each Specified Item", value: "each_specified_item" },
          ],
          "item_constraints::0:item_price_ids": await getAllItemPrices(context),
          "item_constraints::0:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
          "item_constraints::0:constraint": [
            { label: "None", value: "none" },
            { label: "All", value: "all" },
            { label: "Specific", value: "specific" },
            { label: "Criteria", value: "criteria" },
          ],
          "item_constraint_criteria::0:item_type": [
            { label: "Plan", value: "plan" },
            { label: "Addon", value: "addon" },
            { label: "Charge", value: "charge" },
          ],
          "item_constraint_criteria::0:item_family_ids": await getAllItemFamilies(context),
          "coupon_constraints::0:entity_type": [{ label: "Customer", value: "customer" }],
          "coupon_constraints::0:type": [
            { label: "Max Redemptions", value: "max_redemptions" },
            { label: "Unique By", value: "unique_by" },
            { label: "New Customer", value: "new_customer" },
            { label: "Existing Customer", value: "existing_customer" },
          ],
        };

        const hint = {
          currency_code: "required if Multicurrency is enabled .ISO 4217 format",
          discount_percentage: " min=0.01, max=100",
          valid_from: " timestamp(UTC) in seconds",
          valid_till: "timestamp(UTC) in seconds",
          meta_data: "key value pair Json Object",
          "item_constraint_criteria::0:currencies": "ISO 4217 format. comma separated for multi values",
          "item_constraint_criteria::0:item_family_ids": "Comma separated for multi values",

          "item_constraint_criteria::0:item_price_periods":
            "Pass the item price period units for this criterion. period followed by period_units. Such as [1 day,1 week,3 month,6 month]",
          "item_constraints::0:item_price_ids": "Comma separated for multi values",
        };
        const flattened = flattenAndReplace(payload);
        const multiselect = ["item_constraints::0:item_price_ids", "item_constraint_criteria::0:item_family_ids"];

        return GenerateSchema(flattened, ["coupon_id"], options, { coupon_id: "Coupon ID" }, hint, multiselect);
      },
    },

    // ⭐ OUTPUT SCHEMA
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "coupons");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: coupons`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema({
          ...data.coupon,
        });
      },
    },

    // ⭐ EXECUTE
    execute: async (context: AppContext) => {
      try {
        const { coupon_id, ...input }: any = context.payload.data || {};

        const unflatten = unflattenObject(input);
        let cleanedPayload = removeEmpty(unflatten);

        // 🔥 Normalize array fields
        if (Array.isArray(cleanedPayload.item_constraints)) {
          cleanedPayload.item_constraints = cleanedPayload.item_constraints.map((item: any) => ({
            ...item,
            item_price_ids: normalizeCouponIds(item?.item_price_ids),
          }));
        }

        if (Array.isArray(cleanedPayload.item_constraint_criteria)) {
          cleanedPayload.item_constraint_criteria = cleanedPayload.item_constraint_criteria.map((item: any) => ({
            ...item,
            item_family_ids: normalizeCouponIds(item?.item_family_ids),
            currencies: normalizeCouponIds(item?.currencies),
            item_price_periods: normalizeCouponIds(item?.item_price_periods),
          }));
        }

        if (Array.isArray(cleanedPayload.coupon_constraints)) {
          cleanedPayload.coupon_constraints = cleanedPayload.coupon_constraints.map((item: any) => ({
            ...item,
            coupon_ids: normalizeCouponIds(item?.coupon_ids),
          }));
        }

        // =========================================================
        // 🔥 STEP 2 — Convert arrays → Chargebee bracket format
        // =========================================================

        const toBracketString = (arr?: string[]) =>
          Array.isArray(arr) && arr.length > 0 ? `[${arr.join(",")}]` : undefined;

        if (Array.isArray(cleanedPayload.item_constraints)) {
          cleanedPayload.item_constraints = cleanedPayload.item_constraints.map((item: any) => ({
            ...item,
            item_price_ids: toBracketString(item.item_price_ids),
          }));
        }

        if (Array.isArray(cleanedPayload.item_constraint_criteria)) {
          cleanedPayload.item_constraint_criteria = cleanedPayload.item_constraint_criteria.map((item: any) => ({
            ...item,
            item_family_ids: toBracketString(item.item_family_ids),
            currencies: toBracketString(item.currencies),
            item_price_periods: toBracketString(item.item_price_periods),
          }));
        }

        if (Array.isArray(cleanedPayload.coupon_constraints)) {
          cleanedPayload.coupon_constraints = cleanedPayload.coupon_constraints.map((item: any) => ({
            ...item,
            coupon_ids: toBracketString(item.coupon_ids),
          }));
        }

        // =========================================================
        // 🔥 STEP 3 — API Call
        // =========================================================

        const result: any = await makeChargebeeRequest(
          context,
          "POST",
          `coupons/${coupon_id}/update_for_items`,
          cleanedPayload,
          {
            arrayObjectFields: ["item_constraints", "item_constraint_criteria", "coupon_constraints"],
          }
        );

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data.coupon,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Create Coupon");
      }
    },
  },
  create_invoice: {
    id: "create_invoice",
    name: "Create Invoice",
    title: "Create Invoice",
    subtitle: "Generate a new invoice for a customer",
    description: "Creates a new invoice for a specified customer, including charges, items, and billing details.",

    display_priority: 5,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // ⭐ INPUT SCHEMA
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const subscriptionPayload = {
          customer_id: "cust_12345", // REQUIRED
          subscription_id: "",
          currency_code: "",
          invoice_note: "",
          remove_general_note: true,
          po_number: "",

          coupon_ids: "",
          authorization_transaction_id: "",
          payment_source_id: "",
          auto_collection: "",
          net_term_days: 1,

          invoice_date: "",
          token_id: "",
          replace_primary_payment_source: true,
          retain_payment_source: true,
          payment_initiator: "",

          discounts: [
            {
              apply_on: "",

              percentage: 1,
              amount: "",

              item_price_id: "",
              quantity: 1,
            },
          ], //

          // MAIN ITEMS (REQUIRED)

          item_tiers: [
            {
              item_price_id: "",
              starting_unit: 1,
              ending_unit: 1,
              price: "",
              starting_unit_in_decimal: "",
              ending_unit_in_decimal: "",
              price_in_decimal: "",
              pricing_type: "",
              package_size: 4,
            },
          ], //
          item_prices: [
            {
              item_price_id: "",
              quantity: 1,
              quantity_in_decimal: "",
              unit_price: "",
              unit_price_in_decimal: "",
              date_from: "",
              date_to: "",
            },
          ], //
          charges: [
            {
              amount: "",
              amount_in_decimal: 1,
              description: "",
              taxable: true,
              tax_profile_id: "",
              avalara_tax_code: "",
              hsn_code: "",
              taxjar_product_code: "",
              avalara_sale_type: "",
              avalara_transaction_type: 1,
              avalara_service_type: 1,
              date_from: "",
              date_to: ",",
              discount_amount: "",
              discount_percentage: "",
            },
          ], //
          notes_to_remove: [
            {
              entity_type: "",
              entity_id: "",
            },
          ], //

          // COUPONS

          statement_descriptor: { descriptor: "" }, //

          tax_providers_fields: [
            {
              provider_name: "",
              field_id: "",
              field_value: "",
            },
          ],

          payment_intent: {
            id: "",
            gateway_account_id: "",
            gw_token: "",
            payment_method_type: "",
            additional_information: "",
            reference_id: "",
          }, //
          payment_method: {
            type: "",
            gateway_account_id: "",
            tmp_token: "",
            issuing_country: "",
            additional_information: "",
            reference_id: "",
          }, //

          shipping_address: {
            first_name: "John",
            last_name: "Doe",
            line1: "123 Main St",
            line2: "",
            line3: "",
            state_code: "",
            email: "",
            company: "",
            phone: "",
            state: "",
            zip: "",
            validation_status: "",
            city: "New York",
            country: "US",
          }, //
          card: {
            gateway_account_id: "",
            first_name: "",
            last_name: "",
            number: "",
            expiry_month: "",
            expiry_year: "",
            cvv: "",
            preferred_scheme: "",
            billing_addr1: "",
            billing_addr2: "",
            billing_city: "",
            billing_state_code: "",
            billing_state: "",
            billing_zip: "",
            billing_country: "",
            additional_information: "",
          }, //
          bank_account: {
            gateway_account_id: "",
            iban: "",
            first_name: "",
            last_name: "",
            company: "",
            email: "",
            phone: "",
            bank_name: "",
            account_number: "",
            routing_number: "",
            bank_code: "",
            account_type: "",
            account_holder_type: "",
            echeck_type: "",
            issuing_country: "",
            swedish_identity_number: "",
            billing_address: "",
          }, //
        };

        const itempriceidsDropdown = await getAllItemPrices(context);
        const paymentsourceDropDown = await getAllPaymentSources(context);
        const couponDropdown = await getAllCoupons(context);

        const options: any = {
          auto_collection: [
            { label: "on", value: "on" },
            { label: "off", value: "off" },
          ],

          coupon_ids: couponDropdown,
          payment_source_id: paymentsourceDropDown,
          payment_initiator: [
            { label: "customer", value: "customer" },
            { label: "merchant", value: "merchant" },
          ],
          "shipping_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],

          "card:preferred_scheme": [
            { label: "cartes_bancaires", value: "cartes_bancaires" },
            { label: "mastercard", value: "mastercard" },
            { label: "visa", value: "visa" },
          ],
          "bank_account:account_type": [
            { label: "checking", value: "checking" },
            { label: "savings", value: "savings" },
            { label: "business_checking", value: "business_checking" },
            { label: "current", value: "current" },
          ],

          "bank_account:account_holder_type": [
            { label: "individual", value: "individual" },
            { label: "company", value: "savings" },
          ],

          "bank_account:echeck_type": [
            {
              label: "Payment Authorization obtained from the customer via the internet.",
              value: "web",
            },
            {
              label: "Payment Authorization is prearranged between the customer and the merchant.",
              value: "ppd",
            },
            {
              label:
                "Payment Authorization agreement from the corporate customer is required. Applicable for business_checking account_type. ",
              value: "ccd",
            },
          ],
          "payment_method:type": [
            { label: "card", value: "card" },
            {
              label: "paypal_express_checkout",
              value: "paypal_express_checkout",
            },
            { label: "amazon_payments", value: "amazon_payments" },
            { label: "direct_debit", value: "direct_debit" },
            { label: "generic", value: "generic" },
            { label: "alipay", value: "alipay" },
            { label: "unionpay", value: "unionpay" },
            { label: "apple_pay", value: "apple_pay" },
            { label: "wechat_pay", value: "wechat_pay" },
            { label: "ideal", value: "ideal" },
            { label: "google_pay", value: "google_pay" },
            { label: "sofort", value: "sofort" },
            { label: "bancontact", value: "bancontact" },
            { label: "giropay", value: "giropay" },
            { label: "dotpay", value: "dotpay" },
            { label: "upi", value: "upi" },
            { label: "netbanking_emandates", value: "netbanking_emandates" },
            { label: "venmo", value: "venmo" },
            { label: "pay_to", value: "pay_to" },
            { label: "faster_payments", value: "faster_payments" },
            {
              label: "sepa_instant_transfer",
              value: "sepa_instant_transfer",
            },
            {
              label: "automated_bank_transfer",
              value: "automated_bank_transfer",
            },
            { label: "klarna_pay_now", value: "klarna_pay_now" },
            {
              label: "online_banking_poland",
              value: "online_banking_poland",
            },
            {
              label: "payconiq_by_bancontact",
              value: "payconiq_by_bancontact",
            },
            {
              label: "electronic_payment_standard",
              value: "electronic_payment_standard",
            },
            { label: "kbc_payment_button", value: "kbc_payment_button" },
            { label: "pay_by_bank", value: "pay_by_bank" },
            { label: "trustly", value: "trustly" },
            { label: "stablecoin", value: "stablecoin" },
          ],
          "payment_intent:payment_method_type": [
            { label: "card", value: "card" },
            { label: "ideal", value: "ideal" },
            { label: "sofort", value: "sofort" },
            { label: "bancontact", value: "bancontact" },
            { label: "google_pay", value: "google_pay" },
            { label: "dotpay", value: "dotpay" },
            { label: "giropay", value: "giropay" },
            { label: "apple_pay", value: "apple_pay" },
            { label: "upi", value: "upi" },
            { label: "netbanking_emandates", value: "netbanking_emandates" },
            {
              label: "paypal_express_checkout",
              value: "paypal_express_checkout",
            },
            { label: "direct_debit", value: "direct_debit" },
            { label: "boleto", value: "boleto" },
            { label: "venmo", value: "venmo" },
            { label: "amazon_payments", value: "amazon_payments" },
            { label: "pay_to", value: "pay_to" },
            { label: "faster_payments", value: "faster_payments" },
            {
              label: "sepa_instant_transfer",
              value: "sepa_instant_transfer",
            },
            { label: "klarna_pay_now", value: "klarna_pay_now" },
            {
              label: "online_banking_poland",
              value: "online_banking_poland",
            },
            {
              label: "payconiq_by_bancontact",
              value: "payconiq_by_bancontact",
            },
            {
              label: "electronic_payment_standard",
              value: "electronic_payment_standard",
            },
            { label: "kbc_payment_button", value: "kbc_payment_button" },
            { label: "pay_by_bank", value: "pay_by_bank" },
            { label: "trustly", value: "trustly" },
            { label: "stablecoin", value: "stablecoin" },
          ],

          "item_prices::0:item_price_id": itempriceidsDropdown,
          "item_tiers::0:item_price_id": itempriceidsDropdown,
          "item_tiers::0:pricing_type": [
            { label: "per_unit", value: "per_unit" },
            { label: "flat_fee", value: "flat_fee" },
            { label: "package", value: "package" },
          ],
          "charges::0:avalara_sale_type": [
            { label: "wholesale", value: "wholesale" },
            { label: "retail", value: "retail" },
            { label: "consumed", value: "consumed" },
            { label: "vendor_use", value: "vendor_use" },
          ],
          "billing_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],

          "notes_to_remove::0:entity_type": [
            { label: "customer", value: "customer" },
            { label: "subscription", value: "subscription" },
            { label: "coupon", value: "coupon" },
            { label: "plan_item_price", value: "plan_item_price" },
            { label: "addon_item_price", value: "addon_item_price" },
            { label: "addon_item_price", value: "addon_item_price" },
          ],

          "discounts::0:item_price_id": itempriceidsDropdown,

          "discounts::0:apply_on": [
            { label: "invoice_amount", value: "invoice_amount" },
            { label: "specific_item_price", value: "specific_item_price" },
          ],
        };
        const hint = {
          customer_id: "Either this or subscription_id must be provided.",
          subscription_id: "Either this or customer_id must be provided.",

          currency_code: "required if Multicurrency is enabled .(ISO 4217 format)",
          invoice_date: "timestamp(UTC) in seconds",
          "shipping_address:state_code":
            "The ISO 3166-2 state/province code without the country prefix. Currently supported for USA, Canada and India.for Arizona (USA), set state_code as AZ (not US-AZ ).",
          "shipping_address:country": "( ISO 3166 alpha-2 country code)",
          "card:billing_state_code":
            "The ISO 3166-2 state/province code without the country prefix. Currently supported for USA, Canada and India.for Arizona (USA), set state_code as AZ (not US-AZ ).",
          "card:billing_country": "( ISO 3166 alpha-2 country code)",
          "card:additional_information": "value in JSON Object",
          "bank_account:issuing_country": "( ISO 3166 alpha-2 country code)",
          "bank_account:billing_address": "value in JSON Object",
          "payment_method:issuing_country": "( ISO 3166 alpha-2 country code)",
          "payment_method:additional_information": "value in JSON Object",
          "payment_intent:additional_information": "value in JSON Object",
          "item_prices::0:date_from": "timestamp(UTC) in seconds",
          "item_prices::0:date_to": "timestamp(UTC) in seconds",
          "charges::0:date_from": "timestamp(UTC) in seconds",
          "charges::0:date_to": "timestamp(UTC) in seconds",
          "payment_method:tmp_token": "required if reference_id not provided",
        };

        const flattened = flattenAndReplace(subscriptionPayload);

        const data = GenerateSchema(
          flattened,
          [],
          options,
          { customer_id: "Customer ID", subscription_id: "Subscription ID" },
          hint,
          ["coupon_ids"]
        );

        return data;
      },
    },

    // ⭐ OUTPUT SCHEMA
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "invoices");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: invoices`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema({
          ...data.invoice,
        });
      },
    },

    // ⭐ EXECUTE
    execute: async (context: AppContext) => {
      try {
        const input: any = context.payload.data || {};

        const unflatten = unflattenObject(input);
        const cleanedPayload = removeEmpty(unflatten);
        if (cleanedPayload.coupon_ids !== undefined) {
          const normalizedCoupons = normalizeCouponIds(cleanedPayload.coupon_ids);

          if (normalizedCoupons) {
            cleanedPayload.coupon_ids = normalizedCoupons;
          } else {
            delete cleanedPayload.coupon_ids;
          }
        }
        const result: any = await makeChargebeeRequest(
          context,
          "POST",
          "invoices/create_for_charge_items_and_charges",
          cleanedPayload,
          {
            objectFields: [
              "shipping_address",
              "statement_descriptor",
              "card",
              "bank_account",
              "payment_method",
              "payment_intent",
            ],
            arrayObjectFields: [
              "item_prices",
              "item_tiers",
              "charges",
              "notes_to_remove",
              "tax_providers_fields",
              "discounts",
            ],
          }
        );

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data.invoice,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Create Invoice");
      }
    },
  },
  update_invoice: {
    id: "update_invoice",
    name: "Update Invoice",
    title: "Update Invoice",
    subtitle: "Modify an existing invoice",
    description: "Updates billing details, notes, or invoice configuration for an existing invoice.",

    display_priority: 6,

    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,

    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["POST"],
    max_retries: 3,

    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // ⭐ INPUT SCHEMA
    // ⭐ INPUT SCHEMA
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const subscriptionPayload = {
          invoice_id: "cust_12345", // REQUIRED
          vat_number: "",
          vat_number_prefix: "",
          po_number: "",

          comment: "",

          // COUPONS

          statement_descriptor: { descriptor: "" }, //

          shipping_address: {
            first_name: "John",
            last_name: "Doe",
            line1: "123 Main St",
            line2: "",
            line3: "",
            state_code: "",
            email: "",
            company: "",
            phone: "",
            state: "",
            zip: "",
            validation_status: "",
            city: "New York",
            country: "US",
          }, //

          billing_address: {
            first_name: "John",
            last_name: "Doe",
            line1: "123 Main St",
            line2: "",
            line3: "",
            state_code: "",
            email: "",
            company: "",
            phone: "",
            state: "",
            zip: "",
            validation_status: "",
            city: "New York",
            country: "US",
          },
        };

        const options: any = {
          "shipping_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],
          "billing_address:validation_status": [
            { label: "not_validated", value: "not_validated" },
            { label: "invalid", value: "invalid" },
            { label: "valid", value: "valid" },
            { label: "partially_valid", value: "partially_valid" },
          ],
        };
        const hint = {
          "shipping_address:state_code":
            "The ISO 3166-2 state/province code without the country prefix. Currently supported for USA, Canada and India.for Arizona (USA), set state_code as AZ (not US-AZ ).",
          "shipping_address:country": "( ISO 3166 alpha-2 country code)",
          "billing_address:state_code":
            "The ISO 3166-2 state/province code without the country prefix. Currently supported for USA, Canada and India.for Arizona (USA), set state_code as AZ (not US-AZ ).",
          "billing_address:country": "( ISO 3166 alpha-2 country code)",
          vat_number_prefix: "An overridden value for the first two characters of the full VAT number.",
        };

        const flattened = flattenAndReplace(subscriptionPayload);

        const data = GenerateSchema(flattened, ["invoice_id"], options, { invoice_id: "Invoice ID" }, hint);

        return data;
      },
    },

    // ⭐ OUTPUT SCHEMA
    output_schema: {
      fields: async (context: AppContext) => {
        const result: any = await makeChargebeeRequest(context, "GET", "invoices");
        if (result.data?.error) {
          return result;
        }

        if (!result?.data?.list) {
          throw new Error(`No sample data found for endpoint: invoices`);
        }

        const data = deepMergeAll(result.data.list);

        return GenerateSchema({
          ...data.invoice,
        });
      },
    },

    // ⭐ EXECUTE
    execute: async (context: AppContext) => {
      try {
        const { invoice_id, ...input }: any = context.payload.data || {};

        const unflatten = unflattenObject(input);
        const cleanedPayload = removeEmpty(unflatten);
        const result: any = await makeChargebeeRequest(
          context,
          "POST",
          `invoices/${invoice_id}/update_details`,
          cleanedPayload,
          {
            objectFields: ["shipping_address", "statement_descriptor", "billing_address"],
            arrayObjectFields: [],
          }
        );

        if (result?.data?.error) {
          return {
            statusCode: result.statusCode,
            data: { error: result.data.error },
          };
        }

        return {
          statusCode: result.statusCode,
          data: result.data.invoice,
        };
      } catch (err: any) {
        return handleActionError(err, context, "Create Invoice");
      }
    },
  },
};
const triggerMap: Triggers = {
  /////////////////////////////////////////////////////////////////COUPONS TRIGGER 9
  coupon_created: await createCouponTrigger("coupon_created", {
    name: "Coupon Created",
    title: "Coupon Created",
    subtitle: "Triggers when a new coupon is created in Chargebee",
    description: "Fires whenever a new coupon is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_created events.",
  }),
  coupon_deleted: await createCouponTrigger("coupon_deleted", {
    name: "Coupon Deleted",
    title: "Coupon Deleted",
    subtitle: "Triggers when a coupon is deleted in Chargebee",
    description: "Fires whenever a coupon is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_deleted events.",
  }),
  coupon_updated: await createCouponTrigger("coupon_updated", {
    name: "Coupon Updated",
    title: "Coupon Updated",
    subtitle: "Triggers when a coupon is updated in Chargebee",
    description: "Fires whenever an existing coupon is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_updated events.",
  }),

  copon_set_created: await createCouponTrigger("coupon_set_created", {
    name: "Coupon Set Created",
    title: "Coupon Set Created",
    subtitle: "Triggers when a new coupon set is created in Chargebee",
    description: "Fires whenever a new coupon set is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_set_created events.",
  }),
  coupon_set_updated: await createCouponTrigger("coupon_set_updated", {
    name: "Coupon Set Updated",
    title: "Coupon Set Updated",
    subtitle: "Triggers when a coupon set is updated in Chargebee",
    description: "Fires whenever an existing coupon set is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_set_updated events.",
  }),
  coupon_set_deleted: await createCouponTrigger("coupon_set_deleted", {
    name: "Coupon Set Deleted",
    title: "Coupon Set Deleted",
    subtitle: "Triggers when a coupon set is deleted in Chargebee",
    description: "Fires whenever a coupon set is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_set_deleted events.",
  }),

  coupon_codes_added: await createCouponTrigger("coupon_codes_added", {
    name: "Coupon Codes Added",
    title: "Coupon Codes Added",
    subtitle: "Triggers when coupon codes are added to a coupon in Chargebee",
    description: "Fires whenever one or more coupon codes are added to a coupon in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_codes_added events.",
  }),
  coupon_codes_deleted: await createCouponTrigger("coupon_codes_deleted", {
    name: "Coupon Codes Deleted",
    title: "Coupon Codes Deleted",
    subtitle: "Triggers when coupon codes are deleted from a coupon in Chargebee",
    description: "Fires whenever one or more coupon codes are removed from a coupon in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_codes_deleted events.",
  }),
  coupon_codes_updated: await createCouponTrigger("coupon_codes_updated", {
    name: "Coupon Codes Updated",
    title: "Coupon Codes Updated",
    subtitle: "Triggers when coupon codes are updated in Chargebee",
    description: "Fires whenever existing coupon codes are updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive coupon_codes_updated events.",
  }),
  /////////////////////////////////CUSTOMER 24
  customer_created: await createCustomerTrigger("customer_created", {
    name: "Customer Created",
    title: "Customer Created",
    subtitle: "Triggers when a new customer is created in Chargebee",
    description: "Fires whenever a new customer is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive customer_created events.",
  }),
  customer_changed: await createCustomerTrigger("customer_changed", {
    name: "Customer Changed",
    title: "Customer Changed",
    subtitle: "Triggers when a customer is updated in Chargebee",
    description: "Fires whenever an existing customer is modified in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive customer_changed events.",
  }),
  customer_deleted: await createCustomerTrigger("customer_deleted", {
    name: "Customer Deleted",
    title: "Customer Deleted",
    subtitle: "Triggers when a customer is deleted in Chargebee",
    description: "Fires whenever a customer is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive customer_deleted events.",
  }),
  customer_moved_in: await createCustomerTrigger("customer_moved_in", {
    name: "Customer Moved In",
    title: "Customer Moved In",
    subtitle: "Triggers when a customer is moved into a hierarchy in Chargebee",
    description: "Fires whenever a customer is added to a parent account or hierarchy in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive customer_moved_in events.",
  }),
  customer_moved_out: await createCustomerTrigger("customer_moved_out", {
    name: "Customer Moved Out",
    title: "Customer Moved Out",
    subtitle: "Triggers when a customer is removed from a hierarchy in Chargebee",
    description: "Fires whenever a customer is removed from a parent account or hierarchy in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive customer_moved_out events.",
  }),

  card_added: await createCustomerTrigger("card_added", {
    name: "Card Added",
    title: "Card Added",
    subtitle: "Triggers when a card is added to a customer",
    description: "Fires whenever a new card is added to a customer in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive card_added events.",
  }),
  card_deleted: await createCustomerTrigger("card_deleted", {
    name: "Card Deleted",
    title: "Card Deleted",
    subtitle: "Triggers when a card is removed",
    description: "Fires whenever a card is deleted from a customer.",
    help: "Uses Chargebee Webhook Endpoints API to receive card_deleted events.",
  }),
  card_expired: await createCustomerTrigger("card_expired", {
    name: "Card Expired",
    title: "Card Expired",
    subtitle: "Triggers when a card expires",
    description: "Fires when a customer's card expires.",
    help: "Uses Chargebee Webhook Endpoints API to receive card_expired events.",
  }),
  card_expiry_reminder: await createCustomerTrigger("card_expiry_reminder", {
    name: "Card Expiry Reminder",
    title: "Card Expiry Reminder",
    subtitle: "Triggers before card expiry",
    description: "Fires when a reminder is sent for an expiring card.",
    help: "Uses Chargebee Webhook Endpoints API to receive card_expiry_reminder events.",
  }),
  card_updated: await createCustomerTrigger("card_updated", {
    name: "Card Updated",
    title: "Card Updated",
    subtitle: "Triggers when card details change",
    description: "Fires whenever card details are updated.",
    help: "Uses Chargebee Webhook Endpoints API to receive card_updated events.",
  }),

  virtual_bank_account_added: await createCustomerTrigger("virtual_bank_account_added", {
    name: "Virtual Bank Account Added",
    title: "Virtual Bank Account Added",
    subtitle: "Triggers when a virtual bank account is added",
    description: "Fires whenever a virtual bank account is added to a customer.",
    help: "Uses Chargebee Webhook Endpoints API to receive virtual_bank_account_added events.",
  }),
  virtual_bank_account_deleted: await createCustomerTrigger("virtual_bank_account_deleted", {
    name: "Virtual Bank Account Deleted",
    title: "Virtual Bank Account Deleted",
    subtitle: "Triggers when a virtual bank account is removed",
    description: "Fires whenever a virtual bank account is deleted.",
    help: "Uses Chargebee Webhook Endpoints API to receive virtual_bank_account_deleted events.",
  }),
  virtual_bank_account_updated: await createCustomerTrigger("virtual_bank_account_updated", {
    name: "Virtual Bank Account Updated",
    title: "Virtual Bank Account Updated",
    subtitle: "Triggers when bank account details change",
    description: "Fires whenever a virtual bank account is updated.",
    help: "Uses Chargebee Webhook Endpoints API to receive virtual_bank_account_updated events.",
  }),

  hierarchy_created: await createCustomerTrigger("hierarchy_created", {
    name: "Hierarchy Created",
    title: "Hierarchy Created",
    subtitle: "Triggers when customer hierarchy is created",
    description: "Fires whenever a customer hierarchy is created.",
    help: "Uses Chargebee Webhook Endpoints API to receive hierarchy_created events.",
  }),
  hierarchy_deleted: await createCustomerTrigger("hierarchy_deleted", {
    name: "Hierarchy Deleted",
    title: "Hierarchy Deleted",
    subtitle: "Triggers when hierarchy is removed",
    description: "Fires whenever a customer hierarchy is deleted.",
    help: "Uses Chargebee Webhook Endpoints API to receive hierarchy_deleted events.",
  }),

  omnichannel_subscription_item_change_scheduled: await createCustomerTrigger(
    "omnichannel_subscription_item_change_scheduled",
    {
      name: "Subscription Item Change Scheduled",
      title: "Subscription Item Change Scheduled",
      subtitle: "Triggers when an omnichannel item change is scheduled",
      description: "Fires when a subscription item change is scheduled for omnichannel subscriptions.",
      help: "Uses Chargebee Webhook Endpoints API to receive this event.",
    }
  ),
  omnichannel_subscription_item_pause_scheduled: await createCustomerTrigger(
    "omnichannel_subscription_item_pause_scheduled",
    {
      name: "Subscription Item Pause Scheduled",
      title: "Subscription Item Pause Scheduled",
      subtitle: "Triggers when an item pause is scheduled",
      description: "Fires when a pause is scheduled for an omnichannel subscription item.",
      help: "Uses Chargebee Webhook Endpoints API to receive this event.",
    }
  ),
  omnichannel_subscription_item_scheduled_change_removed: await createCustomerTrigger(
    "omnichannel_subscription_item_scheduled_change_removed",
    {
      name: "Scheduled Change Removed",
      title: "Scheduled Change Removed",
      subtitle: "Triggers when a scheduled change is removed",
      description: "Fires when a scheduled change for an omnichannel subscription item is removed.",
      help: "Uses Chargebee Webhook Endpoints API to receive this event.",
    }
  ),

  payment_source_added: await createCustomerTrigger("payment_source_added", {
    name: "Payment Source Added",
    title: "Payment Source Added",
    subtitle: "Triggers when a payment source is added",
    description: "Fires whenever a new payment source is added to a customer.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_source_added events.",
  }),
  payment_source_deleted: await createCustomerTrigger("payment_source_deleted", {
    name: "Payment Source Deleted",
    title: "Payment Source Deleted",
    subtitle: "Triggers when a payment source is removed",
    description: "Fires whenever a payment source is deleted.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_source_deleted events.",
  }),
  payment_source_expired: await createCustomerTrigger("payment_source_expired", {
    name: "Payment Source Expired",
    title: "Payment Source Expired",
    subtitle: "Triggers when a payment source expires",
    description: "Fires when a payment source expires.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_source_expired events.",
  }),
  payment_source_expiring: await createCustomerTrigger("payment_source_expiring", {
    name: "Payment Source Expiring",
    title: "Payment Source Expiring",
    subtitle: "Triggers before payment source expiry",
    description: "Fires when a payment source is about to expire.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_source_expiring events.",
  }),
  payment_source_locally_deleted: await createCustomerTrigger("payment_source_locally_deleted", {
    name: "Payment Source Locally Deleted",
    title: "Payment Source Locally Deleted",
    subtitle: "Triggers when a source is deleted locally",
    description: "Fires when a payment source is deleted only in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive this event.",
  }),
  payment_source_updated: await createCustomerTrigger("payment_source_updated", {
    name: "Payment Source Updated",
    title: "Payment Source Updated",
    subtitle: "Triggers when payment source changes",
    description: "Fires whenever a payment source is updated.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_source_updated events.",
  }),

  //////////promotional credit 2
  promotional_credits_added: await createPromotionalCreditTrigger("promotional_credits_added", {
    name: "Promotional Credits Added",
    title: "Promotional Credits Added",
    subtitle: "Triggers when promotional credits are added to a customer",
    description: "Fires whenever promotional credits are granted to a customer in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive promotional_credits_added events.",
  }),
  promotional_credits_deducted: await createPromotionalCreditTrigger("promotional_credits_deducted", {
    name: "Promotional Credits Deducted",
    title: "Promotional Credits Deducted",
    subtitle: "Triggers when promotional credits are deducted from a customer",
    description: "Fires whenever promotional credits are consumed by a customer in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive promotional_credits_deducted events.",
  }),

  ////////////////////////////Subcription with Subscription Card Customer Invoice-15

  subscription_created: await createSubscriptionWithCustomerInvoiceTrigger("subscription_created", {
    name: "Subscription Created",
    title: "Subscription Created",
    subtitle: "Triggers when a subscription is created",
    description: "Fires whenever a new subscription is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_created events.",
  }),
  subscription_created_with_backdating: await createSubscriptionWithCustomerInvoiceTrigger(
    "subscription_created_with_backdating",
    {
      name: "Subscription Created (Backdated)",
      title: "Subscription Created With Backdating",
      subtitle: "Triggers when a backdated subscription is created",
      description: "Fires whenever a subscription is created with backdating in Chargebee.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_created_with_backdating events.",
    }
  ),

  subscription_activated: await createSubscriptionWithCustomerInvoiceTrigger("subscription_activated", {
    name: "Subscription Activated",
    title: "Subscription Activated",
    subtitle: "Triggers when a subscription is activated",
    description: "Fires whenever a subscription is activated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_activated events.",
  }),
  subscription_activated_with_backdating: await createSubscriptionWithCustomerInvoiceTrigger(
    "subscription_activated_with_backdating",
    {
      name: "Subscription Activated (Backdated)",
      title: "Subscription Activated With Backdating",
      subtitle: "Triggers when a backdated subscription is activated",
      description: "Fires whenever a subscription is activated with backdating.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_activated_with_backdating events.",
    }
  ),

  subscription_canceled_with_backdating: await createSubscriptionWithCustomerInvoiceTrigger(
    "subscription_canceled_with_backdating",
    {
      name: "Subscription Canceled (Backdated)",
      title: "Subscription Canceled With Backdating",
      subtitle: "Triggers when a subscription is canceled with backdating",
      description: "Fires whenever a subscription is canceled with backdating.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_canceled_with_backdating events.",
    }
  ),
  subscription_cancelled: await createSubscriptionWithCustomerInvoiceTrigger("subscription_cancelled", {
    name: "Subscription Cancelled",
    title: "Subscription Cancelled",
    subtitle: "Triggers when a subscription is cancelled",
    description: "Fires whenever a subscription is cancelled in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_cancelled events.",
  }),

  subscription_changed: await createSubscriptionWithCustomerInvoiceTrigger("subscription_changed", {
    name: "Subscription Changed",
    title: "Subscription Changed",
    subtitle: "Triggers when a subscription is updated",
    description: "Fires whenever a subscription is changed in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_changed events.",
  }),
  subscription_changed_with_backdating: await createSubscriptionWithCustomerInvoiceTrigger(
    "subscription_changed_with_backdating",
    {
      name: "Subscription Changed (Backdated)",
      title: "Subscription Changed With Backdating",
      subtitle: "Triggers when a subscription is changed with backdating",
      description: "Fires whenever a subscription is changed with backdating.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_changed_with_backdating events.",
    }
  ),

  subscription_items_renewed: await createSubscriptionWithCustomerInvoiceTrigger("subscription_items_renewed", {
    name: "Subscription Items Renewed",
    title: "Subscription Items Renewed",
    subtitle: "Triggers when subscription items are renewed",
    description: "Fires whenever subscription items are renewed.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_items_renewed events.",
  }),
  subscription_paused: await createSubscriptionWithCustomerInvoiceTrigger("subscription_paused", {
    name: "Subscription Paused",
    title: "Subscription Paused",
    subtitle: "Triggers when a subscription is paused",
    description: "Fires whenever a subscription is paused.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_paused events.",
  }),

  subscription_reactivated: await createSubscriptionWithCustomerInvoiceTrigger("subscription_reactivated", {
    name: "Subscription Reactivated",
    title: "Subscription Reactivated",
    subtitle: "Triggers when a subscription is reactivated",
    description: "Fires whenever a subscription is reactivated.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_reactivated events.",
  }),
  subscription_reactivated_with_backdating: await createSubscriptionWithCustomerInvoiceTrigger(
    "subscription_reactivated_with_backdating",
    {
      name: "Subscription Reactivated (Backdated)",
      title: "Subscription Reactivated With Backdating",
      subtitle: "Triggers when a subscription is reactivated with backdating",
      description: "Fires whenever a subscription is reactivated with backdating.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_reactivated_with_backdating events.",
    }
  ),

  subscription_renewed: await createSubscriptionWithCustomerInvoiceTrigger("subscription_renewed", {
    name: "Subscription Renewed",
    title: "Subscription Renewed",
    subtitle: "Triggers when a subscription renews",
    description: "Fires whenever a subscription is renewed.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_renewed events.",
  }),
  subscription_resumed: await createSubscriptionWithCustomerInvoiceTrigger("subscription_resumed", {
    name: "Subscription Resumed",
    title: "Subscription Resumed",
    subtitle: "Triggers when a paused subscription resumes",
    description: "Fires whenever a paused subscription resumes.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_resumed events.",
  }),
  subscription_started: await createSubscriptionWithCustomerInvoiceTrigger("subscription_started", {
    name: "Subscription Started",
    title: "Subscription Started",
    subtitle: "Triggers when a subscription trial converts or starts",
    description: "Fires whenever a subscription starts.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_started events.",
  }),

  ////////////////////Subcription with Subscription Customer -17
  subscription_advance_invoice_schedule_added: await createSubscriptionWithCustomerTrigger(
    "subscription_advance_invoice_schedule_added",
    {
      name: "Subscription Advance Invoice Schedule Added",
      title: "Subscription Advance Invoice Schedule Added",
      subtitle: "Triggers when an advance invoice schedule is added to a subscription",
      description: "Fires whenever an advance invoice schedule is added to a subscription in Chargebee.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_advance_invoice_schedule_added events.",
    }
  ),
  subscription_advance_invoice_schedule_removed: await createSubscriptionWithCustomerTrigger(
    "subscription_advance_invoice_schedule_removed",
    {
      name: "Subscription Advance Invoice Schedule Removed",
      title: "Subscription Advance Invoice Schedule Removed",
      subtitle: "Triggers when an advance invoice schedule is removed from a subscription",
      description: "Fires whenever an advance invoice schedule is removed from a subscription.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_advance_invoice_schedule_removed events.",
    }
  ),
  subscription_advance_invoice_schedule_updated: await createSubscriptionWithCustomerTrigger(
    "subscription_advance_invoice_schedule_updated",
    {
      name: "Subscription Advance Invoice Schedule Updated",
      title: "Subscription Advance Invoice Schedule Updated",
      subtitle: "Triggers when an advance invoice schedule is updated",
      description: "Fires whenever an advance invoice schedule is updated for a subscription.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_advance_invoice_schedule_updated events.",
    }
  ),

  subscription_trial_end_reminder: await createSubscriptionWithCustomerTrigger("subscription_trial_end_reminder", {
    name: "Subscription Trial End Reminder",
    title: "Subscription Trial End Reminder",
    subtitle: "Triggers when a trial end reminder is sent for a subscription",
    description: "Fires whenever a trial end reminder is issued for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_trial_end_reminder events.",
  }),
  subscription_trial_extended: createSubscriptionWithCustomerTrigger("subscription_trial_extended", {
    name: "Subscription Trial Extended",
    title: "Subscription Trial Extended",
    subtitle: "Triggers when a subscription trial period is extended",
    description: "Fires whenever the trial period of a subscription is extended.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_trial_extended events.",
  }),
  subscription_resumption_scheduled: createSubscriptionWithCustomerTrigger("subscription_resumption_scheduled", {
    name: "Subscription Resumption Scheduled",
    title: "Subscription Resumption Scheduled",
    subtitle: "Triggers when a subscription resumption is scheduled",
    description: "Fires whenever a subscription resumption is scheduled.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_resumption_scheduled events.",
  }),

  subscription_scheduled_cancellation_removed: createSubscriptionWithCustomerTrigger(
    "subscription_scheduled_cancellation_removed",
    {
      name: "Subscription Scheduled Cancellation Removed",
      title: "Subscription Scheduled Cancellation Removed",
      subtitle: "Triggers when a scheduled cancellation is removed",
      description: "Fires whenever a scheduled cancellation is removed from a subscription.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_scheduled_cancellation_removed events.",
    }
  ),
  subscription_scheduled_changes_removed: createSubscriptionWithCustomerTrigger(
    "subscription_scheduled_changes_removed",
    {
      name: "Scheduled Changes Removed",
      title: "Scheduled Changes Removed",
      subtitle: "Triggers when scheduled changes are removed",
      description: "Fires whenever scheduled changes are removed from a subscription.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_scheduled_changes_removed events.",
    }
  ),
  subscription_scheduled_pause_removed: createSubscriptionWithCustomerTrigger("subscription_scheduled_pause_removed", {
    name: "Scheduled Pause Removed",
    title: "Scheduled Pause Removed",
    subtitle: "Triggers when a scheduled pause is removed",
    description: "Fires whenever a scheduled pause is removed from a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_scheduled_pause_removed events.",
  }),

  subscription_scheduled_resumption_removed: createSubscriptionWithCustomerTrigger(
    "subscription_scheduled_resumption_removed",
    {
      name: "Scheduled Resumption Removed",
      title: "Scheduled Resumption Removed",
      subtitle: "Triggers when a scheduled resumption is removed",
      description: "Fires whenever a scheduled resumption is removed from a subscription.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_scheduled_resumption_removed events.",
    }
  ),
  subscription_shipping_address_updated: createSubscriptionWithCustomerTrigger(
    "subscription_shipping_address_updated",
    {
      name: "Subscription Shipping Address Updated",
      title: "Subscription Shipping Address Updated",
      subtitle: "Triggers when a subscription shipping address is updated",
      description: "Fires whenever the shipping address of a subscription is updated.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_shipping_address_updated events.",
    }
  ),
  subscription_cancellation_reminder: createSubscriptionWithCustomerTrigger("subscription_cancellation_reminder", {
    name: "Cancellation Reminder",
    title: "Cancellation Reminder",
    subtitle: "Triggers when a cancellation reminder is sent",
    description: "Fires whenever a cancellation reminder is issued for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_cancellation_reminder events.",
  }),

  subscription_cancellation_scheduled: createSubscriptionWithCustomerTrigger("subscription_cancellation_scheduled", {
    name: "Cancellation Scheduled",
    title: "Cancellation Scheduled",
    subtitle: "Triggers when a subscription cancellation is scheduled",
    description: "Fires whenever a subscription cancellation is scheduled.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_cancellation_scheduled events.",
  }),
  subscription_changes_scheduled: createSubscriptionWithCustomerTrigger("subscription_changes_scheduled", {
    name: "Changes Scheduled",
    title: "Changes Scheduled",
    subtitle: "Triggers when subscription changes are scheduled",
    description: "Fires whenever changes to a subscription are scheduled.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_changes_scheduled events.",
  }),
  subscription_deleted: createSubscriptionWithCustomerTrigger("subscription_deleted", {
    name: "Subscription Deleted",
    title: "Subscription Deleted",
    subtitle: "Triggers when a subscription is deleted",
    description: "Fires whenever a subscription is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_deleted events.",
  }),
  subscription_pause_scheduled: createSubscriptionWithCustomerTrigger("subscription_pause_scheduled", {
    name: "Pause Scheduled",
    title: "Pause Scheduled",
    subtitle: "Triggers when a subscription pause is scheduled",
    description: "Fires whenever a pause is scheduled for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_pause_scheduled events.",
  }),
  subscription_renewal_reminder: createSubscriptionWithCustomerTrigger("subscription_renewal_reminder", {
    name: "Renewal Reminder",
    title: "Renewal Reminder",
    subtitle: "Triggers when a renewal reminder is sent",
    description: "Fires whenever a renewal reminder is issued for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_renewal_reminder events.",
  }),

  //Subcription with Subscription Business -1
  subscription_business_entity_changed: createBusinessEntityTransferSubscriptionTrigger(
    "subscription_business_entity_changed",
    {
      name: "Subscription Business Entity Changed",
      title: "Subscription Business Entity Changed",
      subtitle: "Triggers when a subscription is moved between business entities",
      description: "Fires whenever a subscription is transferred from one business entity to another in Chargebee.",
      help: "Uses Chargebee Webhook Endpoints API to receive subscription_business_entity_changed events.",
    }
  ),

  //Empty Payload -22

  subscription_entitlements_created: createsubscription_entitlementsEventTrigger("subscription_entitlements_created", {
    name: "Subscription Entitlements Created",
    title: "Subscription Entitlements Created",
    subtitle: "Triggers when subscription entitlements are created in Chargebee",
    description: "Fires whenever entitlements are created for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_entitlements_created events.",
  }),
  subscription_entitlements_updated: createsubscription_entitlementsEventTrigger("subscription_entitlements_updated", {
    name: "Subscription Entitlements Updated",
    title: "Subscription Entitlements Updated",
    subtitle: "Triggers when subscription entitlements are updated in Chargebee",
    description: "Fires whenever entitlements are modified for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_entitlements_updated events.",
  }),

  contract_term_cancelled: createEmptyEventTrigger("contract_term_cancelled", {
    name: "Contract Term Cancelled",
    title: "Contract Term Cancelled",
    subtitle: "Triggers when a contract term is cancelled",
    description: "Fires whenever a contract term is cancelled in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive contract_term_cancelled events.",
  }),

  rule_created: createEmptyEventTrigger("rule_created", {
    name: "Rule Created",
    title: "Rule Created",
    subtitle: "Triggers when a rule is created",
    description: "Fires whenever a rule is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive rule_created events.",
  }),

  rule_updated: createEmptyEventTrigger("rule_updated", {
    name: "Rule Updated",
    title: "Rule Updated",
    subtitle: "Triggers when a rule is updated",
    description: "Fires whenever a rule is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive rule_updated events.",
  }),

  rule_deleted: createEmptyEventTrigger("rule_deleted", {
    name: "Rule Deleted",
    title: "Rule Deleted",
    subtitle: "Triggers when a rule is deleted",
    description: "Fires whenever a rule is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive rule_deleted events.",
  }),

  voucher_created: createEmptyEventTrigger("voucher_created", {
    name: "Voucher Created",
    title: "Voucher Created",
    subtitle: "Triggers when a voucher is created",
    description: "Fires whenever a voucher is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive voucher_created events.",
  }),

  voucher_create_failed: createEmptyEventTrigger("voucher_create_failed", {
    name: "Voucher Create Failed",
    title: "Voucher Create Failed",
    subtitle: "Triggers when voucher creation fails",
    description: "Fires whenever voucher creation fails in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive voucher_create_failed events.",
  }),

  voucher_expired: createEmptyEventTrigger("voucher_expired", {
    name: "Voucher Expired",
    title: "Voucher Expired",
    subtitle: "Triggers when a voucher expires",
    description: "Fires whenever a voucher expires in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive voucher_expired events.",
  }),

  token_created: createEmptyEventTrigger("token_created", {
    name: "Token Created",
    title: "Token Created",
    subtitle: "Triggers when a token is created",
    description: "Fires whenever a token is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive token_created events.",
  }),

  token_consumed: createEmptyEventTrigger("token_consumed", {
    name: "Token Consumed",
    title: "Token Consumed",
    subtitle: "Triggers when a token is consumed",
    description: "Fires whenever a token is consumed in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive token_consumed events.",
  }),

  token_expired: createEmptyEventTrigger("token_expired", {
    name: "Token Expired",
    title: "Token Expired",
    subtitle: "Triggers when a token expires",
    description: "Fires whenever a token expires in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive token_expired events.",
  }),

  unbilled_charges_created: createunbilledEventTrigger("unbilled_charges_created", {
    name: "Unbilled Charges Created",
    title: "Unbilled Charges Created",
    subtitle: "Triggers when unbilled charges are created",
    description: "Fires whenever unbilled charges are created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive unbilled_charges_created events.",
  }),

  unbilled_charges_deleted: createunbilledEventTrigger("unbilled_charges_deleted", {
    name: "Unbilled Charges Deleted",
    title: "Unbilled Charges Deleted",
    subtitle: "Triggers when unbilled charges are deleted",
    description: "Fires whenever unbilled charges are deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive unbilled_charges_deleted events.",
  }),

  unbilled_charges_voided: createunbilledEventTrigger("unbilled_charges_voided", {
    name: "Unbilled Charges Voided",
    title: "Unbilled Charges Voided",
    subtitle: "Triggers when unbilled charges are voided",
    description: "Fires whenever unbilled charges are voided in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive unbilled_charges_voided events.",
  }),

  contract_term_created: createEmptyEventTrigger("contract_term_created", {
    name: "Contract Term Created",
    title: "Contract Term Created",
    subtitle: "Triggers when a contract term is created",
    description: "Fires whenever a contract term is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive contract_term_created events.",
  }),

  contract_term_renewed: createEmptyEventTrigger("contract_term_renewed", {
    name: "Contract Term Renewed",
    title: "Contract Term Renewed",
    subtitle: "Triggers when a contract term is renewed",
    description: "Fires whenever a contract term is renewed in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive contract_term_renewed events.",
  }),

  contract_term_completed: createEmptyEventTrigger("contract_term_completed", {
    name: "Contract Term Completed",
    title: "Contract Term Completed",
    subtitle: "Triggers when a contract term completes",
    description: "Fires whenever a contract term completes in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive contract_term_completed events.",
  }),

  contract_term_terminated: createEmptyEventTrigger("contract_term_terminated", {
    name: "Contract Term Terminated",
    title: "Contract Term Terminated",
    subtitle: "Triggers when a contract term is terminated",
    description: "Fires whenever a contract term is terminated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive contract_term_terminated events.",
  }),

  omnichannel_transaction_created: createEmptyEventTrigger("omnichannel_transaction_created", {
    name: "Omnichannel Transaction Created",
    title: "Omnichannel Transaction Created",
    subtitle: "Triggers when an omnichannel transaction is created",
    description: "Fires whenever an omnichannel transaction is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_transaction_created events.",
  }),

  payment_intent_created: createpayment_intensEventTrigger("payment_intent_created", {
    name: "Payment Intent Created",
    title: "Payment Intent Created",
    subtitle: "Triggers when a payment intent is created",
    description: "Fires whenever a payment intent is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_intent_created events.",
  }),

  payment_intent_updated: createpayment_intensEventTrigger("payment_intent_updated", {
    name: "Payment Intent Updated",
    title: "Payment Intent Updated",
    subtitle: "Triggers when a payment intent is updated",
    description: "Fires whenever a payment intent is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_intent_updated events.",
  }),

  /////////////////subscription with the ramp -5

  subscription_ramp_applied: createRampTrigger("subscription_ramp_applied", {
    name: "Subscription Ramp Applied",
    title: "Subscription Ramp Applied",
    subtitle: "Triggers when a ramp is applied to a subscription in Chargebee",
    description: "Fires whenever a ramp execution is successfully applied to a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_ramp_applied events.",
  }),
  subscription_ramp_created: createRampTrigger("subscription_ramp_created", {
    name: "Subscription Ramp Created",
    title: "Subscription Ramp Created",
    subtitle: "Triggers when a ramp is created for a subscription in Chargebee",
    description: "Fires whenever a new ramp is created for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_ramp_created events.",
  }),
  subscription_ramp_deleted: createRampTrigger("subscription_ramp_deleted", {
    name: "Subscription Ramp Deleted",
    title: "Subscription Ramp Deleted",
    subtitle: "Triggers when a ramp is deleted from a subscription in Chargebee",
    description: "Fires whenever a ramp is removed or marked as deleted.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_ramp_deleted events.",
  }),
  subscription_ramp_drafted: createRampTrigger("subscription_ramp_drafted", {
    name: "Subscription Ramp Drafted",
    title: "Subscription Ramp Drafted",
    subtitle: "Triggers when a ramp moves to draft status in Chargebee",
    description: "Fires whenever a ramp transitions into draft state.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_ramp_drafted events.",
  }),
  subscription_ramp_updated: createRampTrigger("subscription_ramp_updated", {
    name: "Subscription Ramp Updated",
    title: "Subscription Ramp Updated",
    subtitle: "Triggers when a ramp is updated for a subscription in Chargebee",
    description: "Fires whenever an existing ramp is modified.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_ramp_updated events.",
  }),

  //Subscription Only -4

  subscription_moved_out: createSubscriptionOnlyTrigger("subscription_moved_out", {
    name: "Subscription Moved Out",
    title: "Subscription Moved Out",
    subtitle: "Triggers when a subscription is moved out of a business entity",
    description: "Fires whenever a subscription is transferred out of a business entity.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_moved_out events.",
  }),
  subscription_moved_in: createSubscriptionOnlyTrigger("subscription_moved_in", {
    name: "Subscription Moved In",
    title: "Subscription Moved In",
    subtitle: "Triggers when a subscription is moved into a business entity",
    description: "Fires whenever a subscription is transferred into a business entity.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_moved_in events.",
  }),
  subscription_movement_failed: createSubscriptionOnlyTrigger("subscription_movement_failed", {
    name: "Subscription Movement Failed",
    title: "Subscription Movement Failed",
    subtitle: "Triggers when a subscription transfer fails",
    description: "Fires whenever a subscription movement operation fails.",
    help: "Uses Chargebee Webhook Endpoints API to receive subscription_movement_failed events.",
  }),
  mrr_updated: createSubscriptionOnlyTrigger("mrr_updated", {
    name: "MRR Updated",
    title: "MRR Updated",
    subtitle: "Triggers when subscription MRR changes",
    description: "Fires whenever the Monthly Recurring Revenue (MRR) of a subscription is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive mrr_updated events.",
  }),
  /////////////////////////////// Invoice only -8
  dunning_updated: createInvoiceOnlyTrigger("dunning_updated", {
    name: "Dunning Updated",
    title: "Dunning Updated",
    subtitle: "Triggers when dunning status changes",
    description: "Fires whenever the dunning process status for an invoice changes in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive dunning_updated events.",
  }),

  invoice_deleted: createInvoiceOnlyTrigger("invoice_deleted", {
    name: "Invoice Deleted",
    title: "Invoice Deleted",
    subtitle: "Triggers when an invoice is deleted",
    description: "Fires whenever an invoice is deleted from Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive invoice_deleted events.",
  }),

  invoice_generated: createInvoiceOnlyTrigger("invoice_generated", {
    name: "Invoice Generated",
    title: "Invoice Generated",
    subtitle: "Triggers when an invoice is generated",
    description: "Fires whenever a new invoice is generated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive invoice_generated events.",
  }),

  invoice_generated_with_backdating: createInvoiceOnlyTrigger("invoice_generated_with_backdating", {
    name: "Invoice Generated (Backdated)",
    title: "Invoice Generated With Backdating",
    subtitle: "Triggers when a backdated invoice is generated",
    description: "Fires whenever a backdated invoice is generated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive invoice_generated_with_backdating events.",
  }),

  invoice_updated: createInvoiceOnlyTrigger("invoice_updated", {
    name: "Invoice Updated",
    title: "Invoice Updated",
    subtitle: "Triggers when an invoice is updated",
    description: "Fires whenever an existing invoice is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive invoice_updated events.",
  }),

  pending_invoice_created: createInvoiceOnlyTrigger("pending_invoice_created", {
    name: "Pending Invoice Created",
    title: "Pending Invoice Created",
    subtitle: "Triggers when a pending invoice is created",
    description: "Fires whenever a pending invoice is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive pending_invoice_created events.",
  }),

  unbilled_charges_invoiced: createInvoiceOnlyTrigger("unbilled_charges_invoiced", {
    name: "Unbilled Charges Invoiced",
    title: "Unbilled Charges Invoiced",
    subtitle: "Triggers when unbilled charges are invoiced",
    description: "Fires whenever unbilled charges are converted into an invoice in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive unbilled_charges_invoiced events.",
  }),

  pending_invoice_updated: createInvoiceOnlyTrigger("pending_invoice_updated", {
    name: "Pending Invoice Updated",
    title: "Pending Invoice Updated",
    subtitle: "Triggers when a pending invoice is updated",
    description: "Fires whenever a pending invoice is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive pending_invoice_updated events.",
  }),

  /////////////////////gift -6
  gift_cancelled: createGiftTrigger("gift_cancelled", {
    name: "Gift Cancelled",
    title: "Gift Cancelled",
    subtitle: "Triggers when a gift is cancelled",
    description: "Fires whenever a scheduled gift is cancelled in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive gift_cancelled events.",
  }),

  gift_claimed: createGiftTrigger("gift_claimed", {
    name: "Gift Claimed",
    title: "Gift Claimed",
    subtitle: "Triggers when a gift is claimed",
    description: "Fires when a gift is successfully claimed by the recipient.",
    help: "Uses Chargebee Webhook Endpoints API to receive gift_claimed events.",
  }),

  gift_expired: createGiftTrigger("gift_expired", {
    name: "Gift Expired",
    title: "Gift Expired",
    subtitle: "Triggers when a gift expires",
    description: "Fires when a gift expires before being claimed.",
    help: "Uses Chargebee Webhook Endpoints API to receive gift_expired events.",
  }),

  gift_scheduled: createGiftTrigger("gift_scheduled", {
    name: "Gift Scheduled",
    title: "Gift Scheduled",
    subtitle: "Triggers when a gift is scheduled",
    description: "Fires whenever a gift is scheduled for future delivery.",
    help: "Uses Chargebee Webhook Endpoints API to receive gift_scheduled events.",
  }),

  gift_unclaimed: createGiftTrigger("gift_unclaimed", {
    name: "Gift Unclaimed",
    title: "Gift Unclaimed",
    subtitle: "Triggers when a gift remains unclaimed",
    description: "Fires when a gift is not claimed within the allowed time.",
    help: "Uses Chargebee Webhook Endpoints API to receive gift_unclaimed events.",
  }),

  gift_updated: createGiftTrigger("gift_updated", {
    name: "Gift Updated",
    title: "Gift Updated",
    subtitle: "Triggers when a gift is updated",
    description: "Fires whenever details of an existing gift are modified.",
    help: "Uses Chargebee Webhook Endpoints API to receive gift_updated events.",
  }),
  ///////////////////////////// attached  item -3
  attached_item_created: createAttachedItemTrigger("attached_item_created", {
    name: "Attached Item Created",
    title: "Attached Item Created",
    subtitle: "Triggers when an attached item is created",
    description: "Fires whenever a new attached item is added to a parent item in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive attached_item_created events.",
  }),

  attached_item_deleted: createAttachedItemTrigger("attached_item_deleted", {
    name: "Attached Item Deleted",
    title: "Attached Item Deleted",
    subtitle: "Triggers when an attached item is deleted",
    description: "Fires whenever an attached item is removed from a parent item in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive attached_item_deleted events.",
  }),

  attached_item_updated: createAttachedItemTrigger("attached_item_updated", {
    name: "Attached Item Updated",
    title: "Attached Item Updated",
    subtitle: "Triggers when an attached item is updated",
    description: "Fires whenever properties of an attached item are modified in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive attached_item_updated events.",
  }),

  //////////////////// transaction -5
  authorization_succeeded: createTransactionTrigger("authorization_succeeded", {
    name: "Authorization Succeeded",
    title: "Authorization Succeeded",
    subtitle: "Triggers when a payment authorization succeeds",
    description: "Fires whenever a transaction authorization is successfully completed in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive authorization_succeeded events.",
  }),

  authorization_voided: createTransactionTrigger("authorization_voided", {
    name: "Authorization Voided",
    title: "Authorization Voided",
    subtitle: "Triggers when a payment authorization is voided",
    description: "Fires whenever a previously authorized transaction is voided in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive authorization_voided events.",
  }),

  transaction_created: createTransactionTrigger("transaction_created", {
    name: "Transaction Created",
    title: "Transaction Created",
    subtitle: "Triggers when a transaction is created",
    description: "Fires whenever a new transaction is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive transaction_created events.",
  }),

  transaction_deleted: createTransactionTrigger("transaction_deleted", {
    name: "Transaction Deleted",
    title: "Transaction Deleted",
    subtitle: "Triggers when a transaction is deleted",
    description: "Fires whenever a transaction is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive transaction_deleted events.",
  }),

  transaction_updated: createTransactionTrigger("transaction_updated", {
    name: "Transaction Updated",
    title: "Transaction Updated",
    subtitle: "Triggers when a transaction is updated",
    description: "Fires whenever an existing transaction is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive transaction_updated events.",
  }),
  // Feature -3
  feature_archived: createFeatureTrigger("feature_archived", {
    name: "Feature Archived",
    title: "Feature Archived",
    subtitle: "Triggers when a feature is archived",
    description: "Fires whenever a feature is archived in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive feature_archived events.",
  }),

  feature_reactivated: createFeatureTrigger("feature_reactivated", {
    name: "Feature Reactivated",
    title: "Feature Reactivated",
    subtitle: "Triggers when an archived feature is reactivated",
    description: "Fires whenever an archived feature is reactivated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive feature_reactivated events.",
  }),

  feature_updated: createFeatureTrigger("feature_updated", {
    name: "Feature Updated",
    title: "Feature Updated",
    subtitle: "Triggers when a feature is updated",
    description: "Fires whenever an existing feature is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive feature_updated events.",
  }),

  //oomnichannel_subscription,Customer-19

  omnichannel_subscription_created: createOmnichannelSubscriptionTrigger("omnichannel_subscription_created", {
    name: "Omnichannel Subscription Created",
    title: "Omnichannel Subscription Created",
    subtitle: "Triggers when an omnichannel subscription is created",
    description: "Fires whenever a new omnichannel subscription is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_created events.",
  }),
  omnichannel_subscription_imported: createOmnichannelSubscriptionTrigger("omnichannel_subscription_imported", {
    name: "Omnichannel Subscription Imported",
    title: "Omnichannel Subscription Imported",
    subtitle: "Triggers when an omnichannel subscription is imported",
    description: "Fires whenever an omnichannel subscription is imported into Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_imported events.",
  }),
  omnichannel_subscription_item_cancellation_scheduled: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_cancellation_scheduled",
    {
      name: "Omni Channel Subscription Item Cancellation Scheduled",
      title: "Omni Channel Subscription Item Cancellation Scheduled",
      subtitle: "Triggers when cancellation is scheduled for an item",
      description: "Fires whenever an omnichannel subscription item cancellation is scheduled.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_cancellation_scheduled events.",
    }
  ),
  omnichannel_subscription_item_cancelled: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_cancelled",
    {
      name: "Omni Channel Subscription Item Cancelled",
      title: "Omni Channel Subscription Item Cancelled",
      subtitle: "Triggers when an omnichannel subscription item is cancelled",
      description: "Fires whenever an omnichannel subscription item is cancelled.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_cancelled events.",
    }
  ),
  omnichannel_subscription_item_changed: createOmnichannelSubscriptionTrigger("omnichannel_subscription_item_changed", {
    name: "Omni Channel Subscription Item Changed",
    title: "Omni Channel Subscription Item Changed",
    subtitle: "Triggers when an omnichannel subscription item changes",
    description: "Fires whenever an omnichannel subscription item is updated.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_changed events.",
  }),
  //////////
  omnichannel_subscription_item_downgraded: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_downgraded",
    {
      name: "Omni Channel Subscription Item Downgraded",
      title: "Omni Channel Subscription Item Downgraded",
      subtitle: "Triggers when an item is downgraded",
      description: "Fires whenever an omnichannel subscription item is downgraded.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_downgraded events.",
    }
  ),
  omnichannel_subscription_item_dunning_expired: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_dunning_expired",
    {
      name: "Omni Channel Subscription Dunning Expired",
      title: "Omni Channel Subscription Dunning Expired",
      subtitle: "Triggers when dunning period expires for an item",
      description: "Fires whenever dunning expires for an omnichannel subscription item.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_dunning_expired events.",
    }
  ),
  omnichannel_subscription_item_dunning_started: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_dunning_started",
    {
      name: "Omni Channel Subscription Dunning Started",
      title: "Omni Channel Subscription Dunning Started",
      subtitle: "Triggers when dunning begins for an item",
      description: "Fires whenever dunning starts for an omnichannel subscription item.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_dunning_started events.",
    }
  ),
  omnichannel_subscription_item_expired: createOmnichannelSubscriptionTrigger("omnichannel_subscription_item_expired", {
    name: "Omni Channel Subscription Item Expired",
    title: "Omni Channel Subscription Item Expired",
    subtitle: "Triggers when an item expires",
    description: "Fires whenever an omnichannel subscription item expires.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_expired events.",
  }),
  omnichannel_subscription_item_grace_period_expired: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_grace_period_expired",
    {
      name: "Omni Channel Subscription Grace Period Expired",
      title: "Omni Channel Subscription Grace Period Expired",
      subtitle: "Triggers when grace period expires",
      description: "Fires whenever the grace period expires for an omnichannel subscription item.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_grace_period_expired events.",
    }
  ),

  omnichannel_subscription_item_grace_period_started: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_grace_period_started",
    {
      name: "Omni Channel Subscription Grace Period Started",
      title: "Omni Channel Subscription Grace Period Started",
      subtitle: "Triggers when grace period begins",
      description: "Fires whenever the grace period starts for an omnichannel subscription item.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_grace_period_started events.",
    }
  ),
  omnichannel_subscription_item_paused: createOmnichannelSubscriptionTrigger("omnichannel_subscription_item_paused", {
    name: "Omni Channel Subscription Item Paused",
    title: "Omni Channel Subscription Item Paused",
    subtitle: "Triggers when an item is paused",
    description: "Fires whenever an omnichannel subscription item is paused.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_paused events.",
  }),
  omnichannel_subscription_item_reactivated: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_reactivated",
    {
      name: "Omni Channel Subscription Item Reactivated",
      title: "Omni Channel Subscription Item Reactivated",
      subtitle: "Triggers when an item is reactivated",
      description: "Fires whenever an omnichannel subscription item is reactivated.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_reactivated events.",
    }
  ),
  omnichannel_subscription_item_renewed: createOmnichannelSubscriptionTrigger("omnichannel_subscription_item_renewed", {
    name: "Omni Channel Subscription Item Renewed",
    title: "Omni Channel Subscription Item Renewed",
    subtitle: "Triggers when an item is renewed",
    description: "Fires whenever an omnichannel subscription item is renewed.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_renewed events.",
  }),
  omnichannel_subscription_item_resubscribed: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_resubscribed",
    {
      name: "Omni Channel Subscription Item Resubscribed",
      title: "Omni Channel Subscription Item Resubscribed",
      subtitle: "Triggers when an item is resubscribed",
      description: "Fires whenever an omnichannel subscription item is resubscribed.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_resubscribed events.",
    }
  ),

  omnichannel_subscription_item_resumed: createOmnichannelSubscriptionTrigger("omnichannel_subscription_item_resumed", {
    name: "Omni Channel Subscription Item Resumed",
    title: "Omni Channel Subscription Item Resumed",
    subtitle: "Triggers when an item resumes",
    description: "Fires whenever an omnichannel subscription item is resumed.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_resumed events.",
  }),
  omnichannel_subscription_item_scheduled_cancellation_removed: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_scheduled_cancellation_removed",
    {
      name: "Omni Channel Subscription Item Scheduled Cancellation Removed",
      title: "Omni Channel Subscription Scheduled Cancellation Removed",
      subtitle: "Triggers when scheduled cancellation is removed",
      description: "Fires whenever scheduled cancellation is removed for an omnichannel subscription item.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_scheduled_cancellation_removed events.",
    }
  ),
  omnichannel_subscription_item_upgraded: createOmnichannelSubscriptionTrigger(
    "omnichannel_subscription_item_upgraded",
    {
      name: "Omni Channel Subscription Item Upgraded",
      title: "Omni Channel Subscription Item Upgraded",
      subtitle: "Triggers when an item is upgraded",
      description: "Fires whenever an omnichannel subscription item is upgraded.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_item_upgraded events.",
    }
  ),
  omnichannel_subscription_moved_in: createOmnichannelSubscriptionTrigger("omnichannel_subscription_moved_in", {
    name: "Omnichannel Subscription Moved In",
    title: "Omnichannel Subscription Moved In",
    subtitle: "Triggers when an omnichannel subscription is moved in",
    description: "Fires whenever an omnichannel subscription is moved into Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_subscription_moved_in events.",
  }),

  // ///////////////order -9
  order_created: createOrderTrigger("order_created", {
    name: "Order Created",
    title: "Order Created",
    subtitle: "Triggers when a new order is created",
    description: "Fires whenever a new order is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_created events.",
  }),

  order_updated: createOrderTrigger("order_updated", {
    name: "Order Updated",
    title: "Order Updated",
    subtitle: "Triggers when an order is updated",
    description: "Fires whenever an existing order is modified in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_updated events.",
  }),

  order_cancelled: createOrderTrigger("order_cancelled", {
    name: "Order Cancelled",
    title: "Order Cancelled",
    subtitle: "Triggers when an order is cancelled",
    description: "Fires whenever an order is cancelled in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_cancelled events.",
  }),

  order_deleted: createOrderTrigger("order_deleted", {
    name: "Order Deleted",
    title: "Order Deleted",
    subtitle: "Triggers when an order is deleted",
    description: "Fires whenever an order is permanently deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_deleted events.",
  }),

  order_ready_to_process: createOrderTrigger("order_ready_to_process", {
    name: "Order Ready to Process",
    title: "Order Ready to Process",
    subtitle: "Triggers when an order is ready for processing",
    description: "Fires when an order becomes ready to be processed.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_ready_to_process events.",
  }),

  order_ready_to_ship: createOrderTrigger("order_ready_to_ship", {
    name: "Order Ready to Ship",
    title: "Order Ready to Ship",
    subtitle: "Triggers when an order is ready for shipment",
    description: "Fires when an order becomes ready to be shipped.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_ready_to_ship events.",
  }),

  order_delivered: createOrderTrigger("order_delivered", {
    name: "Order Delivered",
    title: "Order Delivered",
    subtitle: "Triggers when an order is delivered",
    description: "Fires when an order delivery is completed.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_delivered events.",
  }),

  order_returned: createOrderTrigger("order_returned", {
    name: "Order Returned",
    title: "Order Returned",
    subtitle: "Triggers when an order is returned",
    description: "Fires when a delivered order is returned.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_returned events.",
  }),

  order_resent: createOrderTrigger("order_resent", {
    name: "Order Resent",
    title: "Order Resent",
    subtitle: "Triggers when an order is resent",
    description: "Fires when an order is resent to the customer.",
    help: "Uses Chargebee Webhook Endpoints API to receive order_resent events.",
  }),

  /////////////////feature
  entitlement_overrides_auto_removed: createFeatureImpacteditemSubscriptionTrigger(
    "entitlement_overrides_auto_removed",
    {
      name: "Entitlement Overrides Auto Removed",
      title: "Entitlement Overrides Auto Removed",
      subtitle: "Triggers when overrides are automatically removed",
      description: "Fires when entitlement overrides are automatically removed in Chargebee.",
      help: "Uses Chargebee Webhook Endpoints API to receive entitlement_overrides_auto_removed events.",
    }
  ),
  feature_created: createFeatureImpacteditemSubscriptionTrigger("feature_created", {
    name: "Feature Created",
    title: "Feature Created",
    subtitle: "Triggers when a feature is created",
    description: "Fires whenever a new feature is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive feature_created events.",
  }),
  feature_deleted: createFeatureImpacteditemSubscriptionTrigger("feature_deleted", {
    name: "Feature Deleted",
    title: "Feature Deleted",
    subtitle: "Triggers when a feature is deleted",
    description: "Fires whenever a feature is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive feature_deleted events.",
  }),
  feature_activated: createFeatureImpacteditemSubscriptionTrigger("feature_activated", {
    name: "Feature Activated",
    title: "Feature Activated",
    subtitle: "Triggers when a feature is activated",
    description: "Fires whenever a feature is activated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive feature_activated events.",
  }),
  item_entitlements_removed: createFeatureImpacteditemSubscriptionTrigger("item_entitlements_removed", {
    name: "Item Entitlements Removed",
    title: "Item Entitlements Removed",
    subtitle: "Triggers when entitlements are removed from an item",
    description: "Fires whenever entitlements are removed from an item in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_entitlements_removed events.",
  }),
  item_entitlements_updated: createFeatureImpacteditemSubscriptionTrigger("item_entitlements_updated", {
    name: "Item Entitlements Updated",
    title: "Item Entitlements Updated",
    subtitle: "Triggers when item entitlements are updated",
    description: "Fires whenever entitlements for an item are updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_entitlements_updated events.",
  }),
  ////////////impacted sub-2
  entitlement_overrides_removed: createImpactedSubscriptionTrigger("entitlement_overrides_removed", {
    name: "Entitlement Overrides Removed",
    title: "Entitlement Overrides Removed",
    subtitle: "Triggers when entitlement overrides are removed from subscriptions",
    description: "Fires whenever entitlement overrides are removed in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive entitlement_overrides_removed events.",
  }),
  entitlement_overrides_updated: createImpactedSubscriptionTrigger("entitlement_overrides_updated", {
    name: "Entitlement Overrides Updated",
    title: "Entitlement Overrides Updated",
    subtitle: "Triggers when entitlement overrides are updated for subscriptions",
    description: "Fires whenever entitlement overrides are updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive entitlement_overrides_updated events.",
  }),

  //Feature Impacted Subscription -2
  item_price_entitlements_removed: createFeatureWithImpactedSubscriptionTrigger("item_price_entitlements_removed", {
    name: "Item Price Entitlements Removed",
    title: "Item Price Entitlements Removed",
    subtitle: "Triggers when entitlements are removed from an item price",
    description: "Fires whenever entitlements are removed from an item price in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_price_entitlements_removed events.",
  }),
  item_price_entitlements_updated: createFeatureWithImpactedSubscriptionTrigger("item_price_entitlements_updated", {
    name: "Item Price Entitlements Updated",
    title: "Item Price Entitlements Updated",
    subtitle: "Triggers when item price entitlements are updated",
    description: "Fires whenever entitlements for an item price are updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_price_entitlements_updated events.",
  }),
  //credit notes -4
  credit_note_created: createCreditNoteTrigger("credit_note_created", {
    name: "Credit Note Created",
    title: "Credit Note Created",
    subtitle: "Triggers when a credit note is created",
    description: "Fires whenever a new credit note is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive credit_note_created events.",
  }),
  credit_note_created_with_backdating: createCreditNoteTrigger("credit_note_created_with_backdating", {
    name: "Credit Note Created With Backdating",
    title: "Credit Note Created With Backdating",
    subtitle: "Triggers when a credit note is created with backdating",
    description: "Fires whenever a backdated credit note is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive credit_note_created_with_backdating events.",
  }),
  credit_note_deleted: createCreditNoteTrigger("credit_note_deleted", {
    name: "Credit Note Deleted",
    title: "Credit Note Deleted",
    subtitle: "Triggers when a credit note is deleted",
    description: "Fires whenever a credit note is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive credit_note_deleted events.",
  }),
  credit_note_updated: createCreditNoteTrigger("credit_note_updated", {
    name: "Credit Note Updated",
    title: "Credit Note Updated",
    subtitle: "Triggers when a credit note is updated",
    description: "Fires whenever a credit note is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive credit_note_updated events.",
  }),
  /////////differential price
  differential_price_created: createDifferentialPriceTrigger("differential_price_created", {
    name: "Differential Price Created",
    title: "Differential Price Created",
    subtitle: "Triggers when a differential price is created",
    description: "Fires whenever a differential price is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive differential_price_created events.",
  }),
  differential_price_deleted: createDifferentialPriceTrigger("differential_price_deleted", {
    name: "Differential Price Deleted",
    title: "Differential Price Deleted",
    subtitle: "Triggers when a differential price is deleted",
    description: "Fires whenever a differential price is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive differential_price_deleted events.",
  }),
  differential_price_updated: createDifferentialPriceTrigger("differential_price_updated", {
    name: "Differential Price Updated",
    title: "Differential Price Updated",
    subtitle: "Triggers when a differential price is updated",
    description: "Fires whenever a differential price is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive differential_price_updated events.",
  }),

  ////////////business Entity
  business_entity_created: createBusinessEntityTrigger("business_entity_created", {
    name: "Business Entity Created",
    title: "Business Entity Created",
    subtitle: "Triggers when a business entity is created",
    description: "Fires whenever a new business entity is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive business_entity_created events.",
  }),

  business_entity_updated: createBusinessEntityTrigger("business_entity_updated", {
    name: "Business Entity Updated",
    title: "Business Entity Updated",
    subtitle: "Triggers when a business entity is updated",
    description: "Fires whenever a business entity is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive business_entity_updated events.",
  }),

  business_entity_deleted: createBusinessEntityTrigger("business_entity_deleted", {
    name: "Business Entity Deleted",
    title: "Business Entity Deleted",
    subtitle: "Triggers when a business entity is deleted",
    description: "Fires whenever a business entity is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive business_entity_deleted events.",
  }),
  // ///item
  item_created: createItemTrigger("item_created", {
    name: "Item Created",
    title: "Item Created",
    subtitle: "Triggers when an item is created",
    description: "Fires whenever a new item is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_created events.",
  }),
  item_deleted: createItemTrigger("item_deleted", {
    name: "Item Deleted",
    title: "Item Deleted",
    subtitle: "Triggers when an item is deleted",
    description: "Fires whenever an item is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_deleted events.",
  }),
  item_updated: createItemTrigger("item_updated", {
    name: "Item Updated",
    title: "Item Updated",
    subtitle: "Triggers when an item is updated",
    description: "Fires whenever an item is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_updated events.",
  }),
  //item_family
  item_family_created: createItemFamilyTrigger("item_family_created", {
    name: "Item Family Created",
    title: "Item Family Created",
    subtitle: "Triggers when an item family is created",
    description: "Fires whenever a new item family is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_family_created events.",
  }),
  item_family_deleted: createItemFamilyTrigger("item_family_deleted", {
    name: "Item Family Deleted",
    title: "Item Family Deleted",
    subtitle: "Triggers when an item family is deleted",
    description: "Fires whenever an item family is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_family_deleted events.",
  }),
  item_family_updated: createItemFamilyTrigger("item_family_updated", {
    name: "Item Family Updated",
    title: "Item Family Updated",
    subtitle: "Triggers when an item family is updated",
    description: "Fires whenever an item family is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_family_updated events.",
  }),
  //item pricess
  item_price_created: createItemPriceTrigger("item_price_created", {
    name: "Item Price Created",
    title: "Item Price Created",
    subtitle: "Triggers when an item price is created",
    description: "Fires whenever a new item price is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_price_created events.",
  }),
  item_price_deleted: createItemPriceTrigger("item_price_deleted", {
    name: "Item Price Deleted",
    title: "Item Price Deleted",
    subtitle: "Triggers when an item price is deleted",
    description: "Fires whenever an item price is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_price_deleted events.",
  }),
  item_price_updated: createItemPriceTrigger("item_price_updated", {
    name: "Item Price Updated",
    title: "Item Price Updated",
    subtitle: "Triggers when an item price is updated",
    description: "Fires whenever an item price is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive item_price_updated events.",
  }),
  //invoice sub customer transaction-3
  payment_succeeded: createPaymentEventTrigger("payment_succeeded", {
    name: "Payment Succeeded",
    title: "Payment Succeeded",
    subtitle: "Triggers when a payment succeeds",
    description: "Fires whenever a payment is successfully completed in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_succeeded events.",
  }),
  payment_failed: createPaymentEventTrigger("payment_failed", {
    name: "Payment Failed",
    title: "Payment Failed",
    subtitle: "Triggers when a payment fails",
    description: "Fires whenever a payment attempt fails in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_failed events.",
  }),
  payment_initiated: createPaymentEventTrigger("payment_initiated", {
    name: "Payment Initiated",
    title: "Payment Initiated",
    subtitle: "Triggers when a payment is initiated",
    description: "Fires whenever a payment process is initiated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_initiated events.",
  }),
  /// ///price variant
  price_variant_created: createPriceVariantTrigger("price_variant_created", {
    name: "Price Variant Created",
    title: "Price Variant Created",
    subtitle: "Triggers when a price variant is created",
    description: "Fires whenever a new price variant is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive price_variant_created events.",
  }),
  price_variant_deleted: createPriceVariantTrigger("price_variant_deleted", {
    name: "Price Variant Deleted",
    title: "Price Variant Deleted",
    subtitle: "Triggers when a price variant is deleted",
    description: "Fires whenever a price variant is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive price_variant_deleted events.",
  }),
  price_variant_updated: createPriceVariantTrigger("price_variant_updated", {
    name: "Price Variant Updated",
    title: "Price Variant Updated",
    subtitle: "Triggers when a price variant is updated",
    description: "Fires whenever a price variant is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive price_variant_updated events.",
  }),
  //quotes
  quote_created: createQuoteTrigger("quote_created", {
    name: "Quote Created",
    title: "Quote Created",
    subtitle: "Triggers when a quote is created",
    description: "Fires whenever a new quote is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive quote_created events.",
  }),
  quote_deleted: createQuoteTrigger("quote_deleted", {
    name: "Quote Deleted",
    title: "Quote Deleted",
    subtitle: "Triggers when a quote is deleted",
    description: "Fires whenever a quote is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive quote_deleted events.",
  }),
  quote_updated: createQuoteTrigger("quote_updated", {
    name: "Quote Updated",
    title: "Quote Updated",
    subtitle: "Triggers when a quote is updated",
    description: "Fires whenever a quote is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive quote_updated events.",
  }),
  //tax
  tax_withheld_deleted: createTaxWithheldTrigger("tax_withheld_deleted", {
    name: "Tax Withheld Deleted",
    title: "Tax Withheld Deleted",
    subtitle: "Triggers when a tax withheld record is deleted",
    description: "Fires whenever a tax withheld record is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive tax_withheld_deleted events.",
  }),
  tax_withheld_refunded: createTaxWithheldTrigger("tax_withheld_refunded", {
    name: "Tax Withheld Refunded",
    title: "Tax Withheld Refunded",
    subtitle: "Triggers when withheld tax is refunded",
    description: "Fires whenever a withheld tax amount is refunded in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive tax_withheld_refunded events.",
  }),
  tax_withheld_recorded: createTaxWithheldTrigger("tax_withheld_recorded", {
    name: "Tax Withheld Recorded",
    title: "Tax Withheld Recorded",
    subtitle: "Triggers when tax withheld is recorded",
    description: "Fires whenever a tax withheld record is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive tax_withheld_recorded events.",
  }),
  //sales
  sales_order_created: createSalesOrderTrigger("sales_order_created", {
    name: "Sales Order Created",
    title: "Sales Order Created",
    subtitle: "Triggers when a sales order is created",
    description: "Fires whenever a new sales order is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive sales_order_created events.",
  }),
  sales_order_updated: createSalesOrderTrigger("sales_order_updated", {
    name: "Sales Order Updated",
    title: "Sales Order Updated",
    subtitle: "Triggers when a sales order is updated",
    description: "Fires whenever a sales order is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive sales_order_updated events.",
  }),

  //payment schedule scheme
  payment_schedule_scheme_created: createPaymentScheduleSchemeTrigger("payment_schedule_scheme_created", {
    name: "Payment Schedule Scheme Created",
    title: "Payment Schedule Scheme Created",
    subtitle: "Triggers when a payment schedule scheme is created",
    description: "Fires whenever a new payment schedule scheme is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_schedule_scheme_created events.",
  }),
  payment_schedule_scheme_deleted: createPaymentScheduleSchemeTrigger("payment_schedule_scheme_deleted", {
    name: "Payment Schedule Scheme Deleted",
    title: "Payment Schedule Scheme Deleted",
    subtitle: "Triggers when a payment schedule scheme is deleted",
    description: "Fires whenever a payment schedule scheme is deleted in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_schedule_scheme_deleted events.",
  }),
  ///payement Payment schedule
  payment_schedules_created: createPaymentScheduleTrigger("payment_schedules_created", {
    name: "Payment Schedules Created",
    title: "Payment Schedules Created",
    subtitle: "Triggers when payment schedules are created",
    description: "Fires whenever a new payment schedule is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_schedules_created events.",
  }),
  payment_schedules_updated: createPaymentScheduleTrigger("payment_schedules_updated", {
    name: "Payment Schedules Updated",
    title: "Payment Schedules Updated",
    subtitle: "Triggers when payment schedules are updated",
    description: "Fires whenever a payment schedule is updated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_schedules_updated events.",
  }),
  //
  refund_initiated: createMultiBillingEventTrigger("refund_initiated", {
    name: "Refund Initiated",
    title: "Refund Initiated",
    subtitle: "Triggers when a refund is initiated",
    description: "Fires whenever a refund process is initiated in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive refund_initiated events.",
  }),
  payment_refunded: createMultiBillingEventTrigger("payment_refunded", {
    name: "Payment Refunded",
    title: "Payment Refunded",
    subtitle: "Triggers when a payment is refunded",
    description: "Fires whenever a payment is refunded in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_refunded events.",
  }),
  //omnichannel
  omnichannel_one_time_order_created: createOmnichannelOrderTrigger("omnichannel_one_time_order_created", {
    name: "Omnichannel One-Time Order Created",
    title: "Omnichannel One-Time Order Created",
    subtitle: "Triggers when a one-time omnichannel order is created",
    description: "Fires whenever a new omnichannel one-time order is created in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_one_time_order_created events.",
  }),
  omnichannel_one_time_order_item_cancelled: createOmnichannelOrderTrigger(
    "omnichannel_one_time_order_item_cancelled",
    {
      name: "Omnichannel One-Time Order Item Cancelled",
      title: "Omnichannel One-Time Order Item Cancelled",
      subtitle: "Triggers when an item in a one-time omnichannel order is cancelled",
      description: "Fires whenever an item within an omnichannel one-time order is cancelled in Chargebee.",
      help: "Uses Chargebee Webhook Endpoints API to receive omnichannel_one_time_order_item_cancelled events.",
    }
  ),
  //payment_due_reminder Customer Invoice

  payment_due_reminder: createCustomerInvoiceTrigger("payment_due_reminder", {
    name: "Payment Due Reminder",
    title: "Payment Due Reminder",
    subtitle: "Triggers when a payment due reminder is sent",
    description: "Fires whenever Chargebee sends a payment due reminder for an invoice.",
    help: "Uses Chargebee Webhook Endpoints API to receive payment_due_reminder events.",
  }),
  usage_file_ingested: createUsageFileTrigger("usage_file_ingested", {
    name: "Usage File Ingested",
    title: "Usage File Ingested",
    subtitle: "Triggers when a usage file is successfully ingested",
    description: "Fires whenever a usage file upload is processed and ingested by Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive usage_file_ingested events.",
  }),

  //record_purchase_failed
  record_purchase_failed: createRecordedPurchaseTrigger("record_purchase_failed", {
    name: "Recorded Purchase Failed",
    title: "Recorded Purchase Failed",
    subtitle: "Triggers when a recorded purchase fails",
    description: "Fires whenever Chargebee fails to record a purchase from external stores.",
    help: "Uses Chargebee Webhook Endpoints API to receive record_purchase_failed events.",
  }),
  //purchase
  purchase_created: createPurchaseTrigger("purchase_created", {
    name: "Purchase Created",
    title: "Purchase Created",
    subtitle: "Triggers when a purchase is created",
    description: "Fires whenever a new purchase is recorded in Chargebee.",
    help: "Uses Chargebee Webhook Endpoints API to receive purchase_created events.",
  }),
  //
  add_usages_reminder: createUsageReminderTrigger("add_usages_reminder", {
    name: "Add Usages Reminder",
    title: "Add Usages Reminder",
    subtitle: "Triggers when a reminder to add usages is sent",
    description: "Fires whenever Chargebee sends a reminder to add usage records for a subscription.",
    help: "Uses Chargebee Webhook Endpoints API to receive add_usages_reminder events.",
  }),
};
const webhookMapping: WebhookConfigurations = {
  webhook_verification_http_method: "NONE",

  webhook_event_mapping: {
    coupon_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "coupon_created" }],
      needsRedirection: false,
    },
    coupon_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "coupon_updated" }],
      needsRedirection: false,
    },
    coupon_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "coupon_deleted" }],
      needsRedirection: false,
    },

    coupon_set_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "coupon_set_created",
        },
      ],
      needsRedirection: false,
    },
    coupon_set_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "coupon_set_updated",
        },
      ],
      needsRedirection: false,
    },
    coupon_set_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "coupon_set_deleted",
        },
      ],
      needsRedirection: false,
    },

    coupon_codes_added: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "coupon_codes_added",
        },
      ],
      needsRedirection: false,
    },
    coupon_codes_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "coupon_codes_deleted",
        },
      ],
      needsRedirection: false,
    },
    coupon_codes_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "coupon_codes_updated",
        },
      ],
      needsRedirection: false,
    },

    customer_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "customer_created" }],
      needsRedirection: false,
    },
    customer_changed: {
      conditions: [{ field: "event_type", condition: "equals", value: "customer_changed" }],
      needsRedirection: false,
    },
    customer_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "customer_deleted" }],
      needsRedirection: false,
    },
    customer_moved_out: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "customer_moved_out",
        },
      ],
      needsRedirection: false,
    },
    customer_moved_in: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "customer_moved_in",
        },
      ],
      needsRedirection: false,
    },

    card_added: {
      conditions: [{ field: "event_type", condition: "equals", value: "card_added" }],
      needsRedirection: false,
    },
    card_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "card_updated" }],
      needsRedirection: false,
    },
    card_expiry_reminder: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "card_expiry_reminder",
        },
      ],
      needsRedirection: false,
    },
    card_expired: {
      conditions: [{ field: "event_type", condition: "equals", value: "card_expired" }],
      needsRedirection: false,
    },
    card_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "card_deleted" }],
      needsRedirection: false,
    },

    virtual_bank_account_added: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "virtual_bank_account_added",
        },
      ],
      needsRedirection: false,
    },
    virtual_bank_account_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "virtual_bank_account_updated",
        },
      ],
      needsRedirection: false,
    },
    virtual_bank_account_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "virtual_bank_account_deleted",
        },
      ],
      needsRedirection: false,
    },

    hierarchy_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "hierarchy_created",
        },
      ],
      needsRedirection: false,
    },
    hierarchy_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "hierarchy_deleted",
        },
      ],
      needsRedirection: false,
    },

    omnichannel_subscription_item_change_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_change_scheduled",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_pause_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_pause_scheduled",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_scheduled_change_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_scheduled_change_removed",
        },
      ],
      needsRedirection: false,
    },

    payment_source_added: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_source_added",
        },
      ],
      needsRedirection: false,
    },
    payment_source_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_source_updated",
        },
      ],
      needsRedirection: false,
    },
    payment_source_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_source_deleted",
        },
      ],
      needsRedirection: false,
    },
    payment_source_expiring: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_source_expiring",
        },
      ],
      needsRedirection: false,
    },
    payment_source_expired: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_source_expired",
        },
      ],
      needsRedirection: false,
    },
    payment_source_locally_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_source_locally_deleted",
        },
      ],
      needsRedirection: false,
    },

    promotional_credits_added: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "promotional_credits_added",
        },
      ],
      needsRedirection: false,
    },
    promotional_credits_deducted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "promotional_credits_deducted",
        },
      ],
      needsRedirection: false,
    },

    subscription_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_created",
        },
      ],
      needsRedirection: false,
    },
    subscription_created_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_created_with_backdating",
        },
      ],
      needsRedirection: false,
    },

    subscription_activated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_activated",
        },
      ],
      needsRedirection: false,
    },
    subscription_activated_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_activated_with_backdating",
        },
      ],
      needsRedirection: false,
    },

    subscription_cancelled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_cancelled",
        },
      ],
      needsRedirection: false,
    },
    subscription_canceled_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_canceled_with_backdating",
        },
      ],
      needsRedirection: false,
    },

    subscription_changed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_changed",
        },
      ],
      needsRedirection: false,
    },
    subscription_changed_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_changed_with_backdating",
        },
      ],
      needsRedirection: false,
    },

    subscription_items_renewed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_items_renewed",
        },
      ],
      needsRedirection: false,
    },
    subscription_paused: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_paused",
        },
      ],
      needsRedirection: false,
    },

    subscription_reactivated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_reactivated",
        },
      ],
      needsRedirection: false,
    },
    subscription_reactivated_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_reactivated_with_backdating",
        },
      ],
      needsRedirection: false,
    },

    subscription_renewed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_renewed",
        },
      ],
      needsRedirection: false,
    },
    subscription_resumed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_resumed",
        },
      ],
      needsRedirection: false,
    },
    subscription_started: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_started",
        },
      ],
      needsRedirection: false,
    },

    subscription_advance_invoice_schedule_added: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_advance_invoice_schedule_added",
        },
      ],
      needsRedirection: false,
    },
    subscription_advance_invoice_schedule_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_advance_invoice_schedule_updated",
        },
      ],
      needsRedirection: false,
    },
    subscription_advance_invoice_schedule_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_advance_invoice_schedule_removed",
        },
      ],
      needsRedirection: false,
    },

    subscription_trial_end_reminder: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_trial_end_reminder",
        },
      ],
      needsRedirection: false,
    },
    subscription_trial_extended: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_trial_extended",
        },
      ],
      needsRedirection: false,
    },
    subscription_resumption_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_resumption_scheduled",
        },
      ],
      needsRedirection: false,
    },

    subscription_scheduled_cancellation_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_scheduled_cancellation_removed",
        },
      ],
      needsRedirection: false,
    },
    subscription_scheduled_changes_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_scheduled_changes_removed",
        },
      ],
      needsRedirection: false,
    },
    subscription_scheduled_pause_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_scheduled_pause_removed",
        },
      ],
      needsRedirection: false,
    },
    subscription_scheduled_resumption_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_scheduled_resumption_removed",
        },
      ],
      needsRedirection: false,
    },
    subscription_shipping_address_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_shipping_address_updated",
        },
      ],
      needsRedirection: false,
    },

    subscription_cancellation_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_cancellation_scheduled",
        },
      ],
      needsRedirection: false,
    },
    subscription_cancellation_reminder: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_cancellation_reminder",
        },
      ],
      needsRedirection: false,
    },

    subscription_changes_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_changes_scheduled",
        },
      ],
      needsRedirection: false,
    },
    subscription_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_deleted",
        },
      ],
      needsRedirection: false,
    },
    subscription_pause_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_pause_scheduled",
        },
      ],
      needsRedirection: false,
    },
    subscription_renewal_reminder: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_renewal_reminder",
        },
      ],
      needsRedirection: false,
    },

    subscription_business_entity_changed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_business_entity_changed",
        },
      ],
      needsRedirection: false,
    },

    subscription_entitlements_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_entitlements_created",
        },
      ],
      needsRedirection: false,
    },
    subscription_entitlements_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_entitlements_updated",
        },
      ],
      needsRedirection: false,
    },

    contract_term_cancelled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "contract_term_cancelled",
        },
      ],
      needsRedirection: false,
    },

    rule_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "rule_created" }],
      needsRedirection: false,
    },
    rule_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "rule_updated" }],
      needsRedirection: false,
    },
    rule_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "rule_deleted" }],
      needsRedirection: false,
    },

    voucher_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "voucher_created" }],
      needsRedirection: false,
    },
    voucher_expired: {
      conditions: [{ field: "event_type", condition: "equals", value: "voucher_expired" }],
      needsRedirection: false,
    },
    voucher_create_failed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "voucher_create_failed",
        },
      ],
      needsRedirection: false,
    },

    token_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "token_created" }],
      needsRedirection: false,
    },
    token_consumed: {
      conditions: [{ field: "event_type", condition: "equals", value: "token_consumed" }],
      needsRedirection: false,
    },
    token_expired: {
      conditions: [{ field: "event_type", condition: "equals", value: "token_expired" }],
      needsRedirection: false,
    },

    unbilled_charges_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "unbilled_charges_created",
        },
      ],
      needsRedirection: false,
    },
    unbilled_charges_voided: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "unbilled_charges_voided",
        },
      ],
      needsRedirection: false,
    },
    unbilled_charges_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "unbilled_charges_deleted",
        },
      ],
      needsRedirection: false,
    },

    contract_term_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "contract_term_created",
        },
      ],
      needsRedirection: false,
    },
    contract_term_renewed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "contract_term_renewed",
        },
      ],
      needsRedirection: false,
    },
    contract_term_terminated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "contract_term_terminated",
        },
      ],
      needsRedirection: false,
    },
    contract_term_completed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "contract_term_completed",
        },
      ],
      needsRedirection: false,
    },

    omnichannel_transaction_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_transaction_created",
        },
      ],
      needsRedirection: false,
    },

    payment_intent_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_intent_created",
        },
      ],
      needsRedirection: false,
    },
    payment_intent_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_intent_updated",
        },
      ],
      needsRedirection: false,
    },

    subscription_ramp_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_ramp_created",
        },
      ],
      needsRedirection: false,
    },
    subscription_ramp_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_ramp_deleted",
        },
      ],
      needsRedirection: false,
    },
    subscription_ramp_applied: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_ramp_applied",
        },
      ],
      needsRedirection: false,
    },
    subscription_ramp_drafted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_ramp_drafted",
        },
      ],
      needsRedirection: false,
    },
    subscription_ramp_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_ramp_updated",
        },
      ],
      needsRedirection: false,
    },

    subscription_moved_in: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_moved_in",
        },
      ],
      needsRedirection: false,
    },
    subscription_moved_out: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_moved_out",
        },
      ],
      needsRedirection: false,
    },
    subscription_movement_failed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "subscription_movement_failed",
        },
      ],
      needsRedirection: false,
    },

    mrr_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "mrr_updated" }],
      needsRedirection: false,
    },

    dunning_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "dunning_updated" }],
      needsRedirection: false,
    },

    invoice_generated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "invoice_generated",
        },
      ],
      needsRedirection: false,
    },
    invoice_generated_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "invoice_generated_with_backdating",
        },
      ],
      needsRedirection: false,
    },
    invoice_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "invoice_updated" }],
      needsRedirection: false,
    },
    invoice_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "invoice_deleted" }],
      needsRedirection: false,
    },

    pending_invoice_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "pending_invoice_created",
        },
      ],
      needsRedirection: false,
    },
    pending_invoice_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "pending_invoice_updated",
        },
      ],
      needsRedirection: false,
    },

    unbilled_charges_invoiced: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "unbilled_charges_invoiced",
        },
      ],
      needsRedirection: false,
    },

    gift_scheduled: {
      conditions: [{ field: "event_type", condition: "equals", value: "gift_scheduled" }],
      needsRedirection: false,
    },
    gift_unclaimed: {
      conditions: [{ field: "event_type", condition: "equals", value: "gift_unclaimed" }],
      needsRedirection: false,
    },
    gift_claimed: {
      conditions: [{ field: "event_type", condition: "equals", value: "gift_claimed" }],
      needsRedirection: false,
    },
    gift_expired: {
      conditions: [{ field: "event_type", condition: "equals", value: "gift_expired" }],
      needsRedirection: false,
    },
    gift_cancelled: {
      conditions: [{ field: "event_type", condition: "equals", value: "gift_cancelled" }],
      needsRedirection: false,
    },
    gift_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "gift_updated" }],
      needsRedirection: false,
    },

    attached_item_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "attached_item_created",
        },
      ],
      needsRedirection: false,
    },
    attached_item_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "attached_item_updated",
        },
      ],
      needsRedirection: false,
    },
    attached_item_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "attached_item_deleted",
        },
      ],
      needsRedirection: false,
    },

    authorization_succeeded: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "authorization_succeeded",
        },
      ],
      needsRedirection: false,
    },
    authorization_voided: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "authorization_voided",
        },
      ],
      needsRedirection: false,
    },

    transaction_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "transaction_created",
        },
      ],
      needsRedirection: false,
    },
    transaction_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "transaction_updated",
        },
      ],
      needsRedirection: false,
    },
    transaction_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "transaction_deleted",
        },
      ],
      needsRedirection: false,
    },

    feature_reactivated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "feature_reactivated",
        },
      ],
      needsRedirection: false,
    },
    feature_archived: {
      conditions: [{ field: "event_type", condition: "equals", value: "feature_archived" }],
      needsRedirection: false,
    },
    feature_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "feature_updated" }],
      needsRedirection: false,
    },

    omnichannel_subscription_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_created",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_imported: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_imported",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_cancellation_scheduled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_cancellation_scheduled",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_cancelled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_cancelled",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_changed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_changed",
        },
      ],
      needsRedirection: false,
    },

    omnichannel_subscription_item_downgraded: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_downgraded",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_dunning_expired: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_dunning_expired",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_dunning_started: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_dunning_started",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_expired: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_expired",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_grace_period_expired: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_grace_period_expired",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_grace_period_started: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_grace_period_started",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_paused: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_paused",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_reactivated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_reactivated",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_renewed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_renewed",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_resubscribed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_resubscribed",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_resumed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_resumed",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_scheduled_cancellation_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_scheduled_cancellation_removed",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_item_upgraded: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_item_upgraded",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_subscription_moved_in: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_subscription_moved_in",
        },
      ],
      needsRedirection: false,
    },

    order_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_created" }],
      needsRedirection: false,
    },
    order_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_updated" }],
      needsRedirection: false,
    },
    order_cancelled: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_cancelled" }],
      needsRedirection: false,
    },
    order_delivered: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_delivered" }],
      needsRedirection: false,
    },
    order_returned: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_returned" }],
      needsRedirection: false,
    },
    order_ready_to_process: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "order_ready_to_process",
        },
      ],
      needsRedirection: false,
    },
    order_ready_to_ship: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "order_ready_to_ship",
        },
      ],
      needsRedirection: false,
    },
    order_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_deleted" }],
      needsRedirection: false,
    },
    order_resent: {
      conditions: [{ field: "event_type", condition: "equals", value: "order_resent" }],
      needsRedirection: false,
    },

    entitlement_overrides_auto_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "entitlement_overrides_auto_removed",
        },
      ],
      needsRedirection: false,
    },

    feature_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "feature_created" }],
      needsRedirection: false,
    },
    feature_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "feature_deleted" }],
      needsRedirection: false,
    },
    feature_activated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "feature_activated",
        },
      ],
      needsRedirection: false,
    },

    item_entitlements_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_entitlements_removed",
        },
      ],
      needsRedirection: false,
    },
    item_entitlements_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_entitlements_updated",
        },
      ],
      needsRedirection: false,
    },

    entitlement_overrides_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "entitlement_overrides_removed",
        },
      ],
      needsRedirection: false,
    },
    entitlement_overrides_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "entitlement_overrides_updated",
        },
      ],
      needsRedirection: false,
    },

    item_price_entitlements_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_price_entitlements_updated",
        },
      ],
      needsRedirection: false,
    },
    item_price_entitlements_removed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_price_entitlements_removed",
        },
      ],
      needsRedirection: false,
    },

    credit_note_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "credit_note_created",
        },
      ],
      needsRedirection: false,
    },
    credit_note_created_with_backdating: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "credit_note_created_with_backdating",
        },
      ],
      needsRedirection: false,
    },
    credit_note_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "credit_note_updated",
        },
      ],
      needsRedirection: false,
    },
    credit_note_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "credit_note_deleted",
        },
      ],
      needsRedirection: false,
    },

    differential_price_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "differential_price_created",
        },
      ],
      needsRedirection: false,
    },
    differential_price_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "differential_price_updated",
        },
      ],
      needsRedirection: false,
    },
    differential_price_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "differential_price_deleted",
        },
      ],
      needsRedirection: false,
    },

    business_entity_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "business_entity_created",
        },
      ],
      needsRedirection: false,
    },
    business_entity_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "business_entity_updated",
        },
      ],
      needsRedirection: false,
    },
    business_entity_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "business_entity_deleted",
        },
      ],
      needsRedirection: false,
    },

    item_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "item_created" }],
      needsRedirection: false,
    },
    item_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "item_updated" }],
      needsRedirection: false,
    },
    item_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "item_deleted" }],
      needsRedirection: false,
    },

    item_family_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_family_created",
        },
      ],
      needsRedirection: false,
    },
    item_family_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_family_updated",
        },
      ],
      needsRedirection: false,
    },
    item_family_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_family_deleted",
        },
      ],
      needsRedirection: false,
    },

    item_price_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_price_created",
        },
      ],
      needsRedirection: false,
    },
    item_price_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_price_updated",
        },
      ],
      needsRedirection: false,
    },
    item_price_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "item_price_deleted",
        },
      ],
      needsRedirection: false,
    },

    payment_succeeded: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_succeeded",
        },
      ],
      needsRedirection: false,
    },
    payment_failed: {
      conditions: [{ field: "event_type", condition: "equals", value: "payment_failed" }],
      needsRedirection: false,
    },
    payment_initiated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_initiated",
        },
      ],
      needsRedirection: false,
    },

    price_variant_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "price_variant_created",
        },
      ],
      needsRedirection: false,
    },
    price_variant_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "price_variant_updated",
        },
      ],
      needsRedirection: false,
    },
    price_variant_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "price_variant_deleted",
        },
      ],
      needsRedirection: false,
    },

    quote_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "quote_created" }],
      needsRedirection: false,
    },
    quote_updated: {
      conditions: [{ field: "event_type", condition: "equals", value: "quote_updated" }],
      needsRedirection: false,
    },
    quote_deleted: {
      conditions: [{ field: "event_type", condition: "equals", value: "quote_deleted" }],
      needsRedirection: false,
    },

    tax_withheld_recorded: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "tax_withheld_recorded",
        },
      ],
      needsRedirection: false,
    },
    tax_withheld_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "tax_withheld_deleted",
        },
      ],
      needsRedirection: false,
    },
    tax_withheld_refunded: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "tax_withheld_refunded",
        },
      ],
      needsRedirection: false,
    },

    sales_order_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "sales_order_created",
        },
      ],
      needsRedirection: false,
    },
    sales_order_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "sales_order_updated",
        },
      ],
      needsRedirection: false,
    },

    payment_schedules_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_schedules_created",
        },
      ],
      needsRedirection: false,
    },
    payment_schedules_updated: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_schedules_updated",
        },
      ],
      needsRedirection: false,
    },
    payment_schedule_scheme_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_schedule_scheme_created",
        },
      ],
      needsRedirection: false,
    },
    payment_schedule_scheme_deleted: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_schedule_scheme_deleted",
        },
      ],
      needsRedirection: false,
    },

    refund_initiated: {
      conditions: [{ field: "event_type", condition: "equals", value: "refund_initiated" }],
      needsRedirection: false,
    },
    payment_refunded: {
      conditions: [{ field: "event_type", condition: "equals", value: "payment_refunded" }],
      needsRedirection: false,
    },

    omnichannel_one_time_order_created: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_one_time_order_created",
        },
      ],
      needsRedirection: false,
    },
    omnichannel_one_time_order_item_cancelled: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "omnichannel_one_time_order_item_cancelled",
        },
      ],
      needsRedirection: false,
    },

    payment_due_reminder: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "payment_due_reminder",
        },
      ],
      needsRedirection: false,
    },

    usage_file_ingested: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "usage_file_ingested",
        },
      ],
      needsRedirection: false,
    },

    record_purchase_failed: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "record_purchase_failed",
        },
      ],
      needsRedirection: false,
    },
    purchase_created: {
      conditions: [{ field: "event_type", condition: "equals", value: "purchase_created" }],
      needsRedirection: false,
    },
    add_usages_reminder: {
      conditions: [
        {
          field: "event_type",
          condition: "equals",
          value: "add_usages_reminder",
        },
      ],
      needsRedirection: false,
    },
  },
};

export const ChargebeeApp: App = {
  id: "chargebee",
  name: "Chargebee",
  description: "Chargebee is a subscription billing platform for managing recurring revenue.",
  version: "1.0.0",
  iconUrl: "https://www.chargebee.com/favicon.ico",
  appType: "App",
  category: ["Subscription Billing", "Finance"],
  tags: ["billing"],
  visibility: "public",

  has_actions: true, // Enable as needed
  has_triggers: true, // Enable as needed
  has_custom_action: false,
  secure_tunnel: false,
  connection: {
    fields: [
      {
        name: "apiKey",
        type: "string",
        label: "API Key",
        placeholder: "Enter your API Key",
        required: { value: true, message: "API Key is required" },
      },

      {
        name: "base_url",
        type: "string",
        label: "Base URL",
        placeholder: "https://test-account.chargebee.com",
        required: { value: true, message: "Base URl is required." },
      },
    ],
    auth: {
      type: "credentials",
      validate: async (context: AppContext): Promise<any> => {
        const response = await validateConnection(context);
        if (response?.error) {
          return { validated: false };
        }
        return { validated: true };
      },
    },
    credentials: [],
  },

  actions: actionsMap,

  triggers: triggerMap,
  webhook_configurations: webhookMapping,

  object_definitions: {},
  pick_lists: {},
  methods: {
    test: async function (context: AppContext): Promise<boolean> {
      const response: any = await makeChargebeeRequest(context, "GET", "customers");
      return !response.error;
    },
    authorize: function (): Promise<Record<string, unknown>> {
      throw new Error("OAuth not supported for this app");
    },
    refresh: function (): Promise<Record<string, unknown>> {
      throw new Error("Token refresh not supported for this app");
    },
    identity: function (): Promise<Record<string, unknown>> {
      throw new Error("Identity not supported for this app");
    },
    validate: async function (context: AppContext): Promise<Record<string, unknown>> {
      const response: any = await makeChargebeeRequest(context, "GET", "customers");
      return { valid: !response.error };
    },
    pkce: function (): Promise<Record<string, unknown>> {
      throw new Error("PKCE not supported for this app");
    },
  },

  test: async (context: AppContext): Promise<any> => {
    const response: any = await makeChargebeeRequest(context, "GET", "customers");
    return !!(response && response.data);
  },
  streams: {},
};

export default ChargebeeApp;

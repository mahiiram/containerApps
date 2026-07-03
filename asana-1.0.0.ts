import {
  App,
  AppContext,
  ExecutionPayload,
  Field,
  FieldType,
  ControlType,
  WebhookTrigger,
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

function flattenAndGenerateSchema(
  obj: Record<string, any>,
  requiredFields: string[] = [],
  options: Record<string, any> = {},
  labelFields: Record<string, string> = {} // New parameter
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
  // 2. HELPERS (INLINE)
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

  // function prettifyLabel(key: string): string {
  //   return key
  //     .replace(/([a-z])([A-Z])/g, "$1 $2")
  //     .replace(/[._-]/g, " ")
  //     .split(" ")
  //     .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
  //     .join(" ");
  // }
  function prettifyLabel(key: string): string {
    return (
      key
        // split camelCase
        .replace(/([a-z])([A-Z])/g, "$1 $2")

        // replace separators with space
        .replace(/[._-]/g, " ")

        // 🚀 remove numbers + special chars
        //  .replace(/[^a-zA-Z\s]/g, " ")

        // collapse extra spaces
        .replace(/\s+/g, " ")

        .trim()

        // Title Case
        .split(" ")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(" ")
    );
  }

  // Get label - check labelFields first, fallback to prettifyLabel
  function getLabel(key: string): string {
    if (labelFields && labelFields[key]) {
      return labelFields[key];
    }
    return prettifyLabel(key);
  }

  function isIndexedArrayPath(key: string): boolean {
    return /\.\d+\./.test(key) || /\.\d+$/.test(key);
  }

  // SHALLOW FIELD GENERATION (INLINE)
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
    const field: any = {
      name,
      label: getLabel(name), // Use getLabel instead of prettifyLabel
      optional: true,
      type,
      control_type: getControlType(type),
      hint: `Enter ${prettifyLabel(name)}`, // Keep hint with prettifyLabel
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
  // 3. BUILD FINAL SCHEMA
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

      const field: any = {
        name: key,
        label: getLabel(key), // Use getLabel instead of prettifyLabel
        type,
        control_type: getControlType(type),
        optional: !requiredFields.includes(key),
        hint: `Enter ${prettifyLabel(key)}`, // Keep hint with prettifyLabel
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
        field.control_type = "select";
      }

      // Arrays of objects
      // if (type === "array" && Array.isArray(value) && value.length > 0 && typeof value[0] === "object") {
      //   field.of = "object";
      //   field.label = `${getLabel(key)} (iteration)`; // Use getLabel here too
      //   if (!isIndexedArrayPath(key)) {
      //     field.propChildren = generateFieldsShallow(value[0]);
      //   }
      // }

      // // Arrays of strings
      // if (type === "array" && Array.isArray(value) && value.length > 0 && typeof value[0] === "string") {
      //   field.of = "string";
      //   field.label = `${getLabel(key)} (iteration)`; // Use getLabel here too
      // }
      // if (type === "array" && Array.isArray(value) && value.length > 0 && typeof value[0] === "number") {
      //   field.of = "number";
      //   field.label = `${getLabel(key)} (iteration)`; // Use getLabel here too
      // }
      if (type === "array" && Array.isArray(value) && value.length > 0) {
        const first = value[0];

        field.label = `${getLabel(key)} (Iteration)`;

        if (typeof first === "object") {
          field.of = "object";

          if (!isIndexedArrayPath(key)) {
            field.propChildren = generateFieldsShallow(first);
          }
        } else if (typeof first === "string") {
          field.of = "string";
        } else if (typeof first === "number") {
          field.of = "number"; // <- small fix (was incorrectly string before)
        }
      }

      return field;
    });
}

function removeEmpty(obj: any): any {
  Object.keys(obj).forEach((key) => {
    const val = obj[key];
    if (Array.isArray(val)) {
      obj[key] = val
        .map((item) => (typeof item === "object" && item !== null ? removeEmpty(item) : item))
        .filter(
          (item) =>
            item !== "" &&
            item !== null &&
            item !== undefined &&
            !(typeof item === "number" && isNaN(item)) &&
            (typeof item !== "object" || Object.keys(item).length > 0)
        );
      if (obj[key].length === 0) delete obj[key];
    } else if (typeof val === "object" && val !== null) {
      removeEmpty(val);
      if (Object.keys(val).length === 0) delete obj[key];
    } else if (val === "" || val === null || val === undefined || (typeof val === "number" && isNaN(val))) {
      delete obj[key];
    }
  });
  return obj;
}
function flattenObject(obj: any, parentKey: string = "", result: Record<string, any> = {}): Record<string, any> {
  for (const key in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const newKey = parentKey ? `${parentKey}.${key}` : key;
    const value = obj[key];
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === "object" && item !== null) {
          flattenObject(item, `${newKey}.${index}`, result);
        } else {
          result[`${newKey}.${index}`] = item;
        }
      });
    } else if (typeof value === "object" && value !== null) {
      flattenObject(value, newKey, result);
    } else {
      result[newKey] = value;
    }
  }
  return result;
}

function deepMergeAll(objects: any[]): any {
  if (!Array.isArray(objects)) return {};

  function deepMerge(obj1: any, obj2: any) {
    // ✔ Merge arrays by taking the LONGEST one (most complete sample)
    if (Array.isArray(obj1) && Array.isArray(obj2)) {
      return obj2.length > obj1.length ? obj2 : obj1;
    }

    // ✔ Merge plain objects
    if (isPlainObject(obj1) && isPlainObject(obj2)) {
      const result: any = { ...obj1 };

      for (const key of Object.keys(obj2)) {
        if (result[key] === undefined || result[key] === null) {
          result[key] = obj2[key];
        } else {
          result[key] = deepMerge(result[key], obj2[key]);
        }
      }

      return result;
    }

    // ✔ Prefer richer (non-null) values
    if (obj1 === null && obj2 !== null) return obj2;
    return obj1 !== undefined ? obj1 : obj2;
  }

  function isPlainObject(value: any) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  // ✔ Reduce all objects into one merged master sample
  return objects.filter((o) => o && typeof o === "object").reduce((acc, obj) => deepMerge(acc, obj), {});
}

async function makeAsanaRequest(
  context: AppContext,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown
): Promise<ExecutionPayload> {
  const { access_token }: any = context.auth;

  if (!access_token) {
    return {
      statusCode: 401,
      data: { error: "Missing OAuth access token. Please reconnect Asana." },
    };
  }

  const base_url = "https://app.asana.com/api/1.0";
  const url = `${base_url}/${path.replace(/^\/+/, "")}`;

  // console.log("🌐 Asana → Request URL:", url);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${access_token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  try {
    const response = await context.fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    // console.log("resposnse", response);

    const text = await response.text();
    //  console.log("text", text);

    let parsed: any;

    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = text;
    }
    //  console.log("parsed", parsed);

    if (!response.ok) {
      // console.log("error");
      return {
        statusCode: response.status,
        data: { error: parsed || response.statusText },
      };
    }

    return { statusCode: response.status, data: parsed.data };
  } catch (err: any) {
    context.logger?.error("Asana API Error:", err);
    return {
      statusCode: 500,
      data: { error: err?.message || "Unexpected API error" },
    };
  }
}

async function validateConnection(context: AppContext): Promise<{ success: boolean; error?: string }> {
  try {
    const resp: any = await makeAsanaRequest(context, "GET", "users/me");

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
async function getOutputSchema(context: AppContext, module: string, errorMessage?: string, body?: any): Promise<any> {
  try {
    const method = body ? "POST" : "GET";
    const response = await makeAsanaRequest(context, method, module, body);
    // console.log("response=========>", response);

    if (!response || response.statusCode >= 400) {
      const msg: any =
        response?.data?.message ||
        response?.data?.error ||
        errorMessage ||
        `Failed to fetch data for module: ${module}`;

      context.logger?.error(`[getAsanaOutputSchema] API error for module ${module}:`, response?.data);
      throw new Error(msg);
    }

    const data = response.data ?? [];
    // console.log("data", data);

    if (!data || (Array.isArray(data) && data.length === 0)) {
      throw new Error(errorMessage || `No sample data found for module: ${module}`);
    }

    // 🔥 Correct sampling rule for arrays
    // const sample = Array.isArray(data)
    //   ? data.find(item => typeof item === "object" && item !== null) || {}
    //   : data;
    const mergedData = Array.isArray(data) ? deepMergeAll(data) : data;

    // 🔥 Generate schema using ONLY ONE object
    const schema = flattenAndGenerateSchema(mergedData);

    return schema;
  } catch (error: any) {
    context.logger?.error(`[getAsanaOutputSchema] Unexpected error for ${module}:`, error);
    throw new Error(error?.message || `Error generating schema for module: ${module}`);
  }
}
async function getOutputTaskSchema(
  context: AppContext,
  module: string,
  errorMessage?: string,
  body?: any
): Promise<any> {
  try {
    const method = body ? "POST" : "GET";
    const response = await makeAsanaRequest(context, method, module, body);
    // console.log("response=========>", response);

    if (!response || response.statusCode >= 400) {
      const msg: any =
        response?.data?.message ||
        response?.data?.error ||
        errorMessage ||
        `Failed to fetch data for module: ${module}`;

      context.logger?.error(`[getAsanaOutputSchema] API error for module ${module}:`, response?.data);
      throw new Error(msg);
    }

    const data: any = response.data ?? [];
    // console.log("data", data);

    if (!data || (Array.isArray(data) && data.length === 0)) {
      throw new Error(errorMessage || `No sample data found for module: ${module}`);
    }

    // 🔥 Correct sampling rule for arrays
    // const sample = Array.isArray(data)
    //   ? data.find(item => typeof item === "object" && item !== null) || {}
    //   : data;
    // const mergedData = Array.isArray(data) ? deepMergeAll(data) : data;

    // console.log("data[0]", data[0]);
    // 🔥 Generate schema using ONLY ONE object
    const schema = flattenAndGenerateSchema(data[0]);

    return schema;
  } catch (error: any) {
    context.logger?.error(`[getAsanaOutputSchema] Unexpected error for ${module}:`, error);
    throw new Error(error?.message || `Error generating schema for module: ${module}`);
  }
}
async function getOutputTaskSchema2(
  context: AppContext,
  module?: string,
  errorMessage?: string,
  body?: any
): Promise<any> {
  try {
    let projectIds: any = context.payload.config_fields.project_id;
    // console.log("projectIds", projectIds);
    if (!projectIds) {
      throw new Error("project_id missing");
    }

    // Normalize into array (supports: single string, CSV, array)
    if (typeof projectIds === "string") {
      projectIds = projectIds
        .split(",") // CSV → array
        .map((id) => id.trim()) // remove spaces
        .filter(Boolean); // remove empty values
    }

    if (Array.isArray(projectIds)) {
      projectIds = projectIds
        .map((id) => String(id).trim()) // ensure all values are strings
        .filter(Boolean);
    }

    if (!Array.isArray(projectIds) || projectIds.length === 0) {
      throw new Error("Invalid project_id format");
    }

    const firstProjectId = projectIds[0];

    // ---------------------------------------------------------
    // 1. Fetch FULL TASK DATA from the FIRST project
    // ---------------------------------------------------------
    const optFields = `actual_time_minutes,approval_status,assignee,assignee.name,assignee_section,assignee_section.name,assignee_status,completed,completed_at,completed_by,completed_by.name,created_at,created_by,custom_fields,custom_fields.asana_created_field,custom_fields.created_by,custom_fields.created_by.name,custom_fields.currency_code,custom_fields.custom_label,custom_fields.custom_label_position,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.default_access_level,custom_fields.description,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.format,custom_fields.has_notifications_enabled,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.is_global_to_workspace,custom_fields.is_value_read_only,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.people_value,custom_fields.people_value.name,custom_fields.precision,custom_fields.privacy_setting,custom_fields.reference_value,custom_fields.reference_value.name,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,custom_type,custom_type.name,custom_type_status_option,custom_type_status_option.name,dependencies,dependents,due_at,due_on,external,external.data,followers,followers.name,hearted,hearts,hearts.user,hearts.user.name,html_notes,is_rendered_as_separator,liked,likes,likes.user,likes.user.name,memberships,memberships.project,memberships.project.name,memberships.section,memberships.section.name,modified_at,name,notes,num_hearts,num_likes,num_subtasks,parent,parent.created_by,parent.name,parent.resource_subtype,permalink_url,projects,projects.name,resource_subtype,start_at,start_on,tags,tags.name,workspace,workspace.name`;

    const firstEndpoint = `projects/${firstProjectId}/tasks?opt_fields=${optFields}`;

    const firstResponse = await makeAsanaRequest(context, "GET", firstEndpoint);

    if (!firstResponse?.data || !Array.isArray(firstResponse.data) || firstResponse.data.length === 0) {
      throw new Error(`No sample tasks found in base project ${firstProjectId}`);
    }

    // Base sample task
    let finalTask = firstResponse.data[0];

    // We will merge more custom fields into: finalTask.custom_fields
    if (!Array.isArray(finalTask.custom_fields)) finalTask.custom_fields = [];

    // ---------------------------------------------------------
    // 2. For each remaining project → fetch only its custom fields
    // ---------------------------------------------------------
    // console.log("level two ");
    for (let i = 1; i < projectIds.length; i++) {
      // console.log("level two ");
      const pid = projectIds[i];

      const cfEndpoint = `projects/${pid}/custom_field_settings?limit=100`;
      const cfResponse: any = await makeAsanaRequest(context, "GET", cfEndpoint);

      const settings = Array.isArray(cfResponse?.data) ? cfResponse.data : cfResponse?.data?.data || [];

      // Extract only custom field objects
      for (const s of settings) {
        if (!s?.custom_field) continue;

        // Avoid duplicates
        const exists = finalTask.custom_fields.some((f: any) => f.gid === s.custom_field.gid);
        if (!exists) {
          finalTask.custom_fields.push(s.custom_field);
        }
      }
    }

    // ---------------------------------------------------------
    // 3. Now build schema from the "merged" finalTask
    // ---------------------------------------------------------
    const schema = flattenAndGenerateSchema(finalTask);

    return schema;
  } catch (error: any) {
    context.logger?.error(`[getOutputTaskSchema2] Unexpected error:`, error);
    throw new Error(error?.message || "Error generating output task schema");
  }
}

async function getAllProject(context: AppContext): Promise<any[]> {
  try {
    const workspace_id = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    if (!workspace_id) {
      throw new Error("Workspace ID is required.");
    }

    let formattedProjects: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `projects?workspace=${workspace_id}&limit=100&offset=${nextPage}`
        : `projects?workspace=${workspace_id}&limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      // Handle both response formats:
      // result.data = []
      // result.data = { data:[], next_page:{} }
      const projects = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = projects.map((project: any) => ({
        label: project.name ?? "Unnamed Project",
        value: project.gid,
      }));

      formattedProjects.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return formattedProjects; // ✔ return only array
  } catch (error) {
    console.error("❌ Error fetching Asana projects:", error);
    return []; // safer fallback
  }
}

async function getAllProjectSection(context: AppContext): Promise<any[]> {
  try {
    const projectID = context.payload.data?.project_id || context.payload.config_fields?.project_id;

    if (!projectID) {
      throw new Error("Project ID is required.");
    }

    let allSections: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `projects/${projectID}/sections?limit=100&offset=${nextPage}`
        : `projects/${projectID}/sections?limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      // Support both styles:
      // 1) result.data = []
      // 2) result.data = { data: [], next_page:{} }
      const sections = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = sections.map((section: any) => ({
        label: section.name ?? "Unnamed Section",
        value: section.gid,
      }));

      allSections.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allSections; // ✔ returns only the array
  } catch (error) {
    console.error("❌ Error fetching Asana project sections:", error);
    return []; // return empty array on failure
  }
}

async function getAllWorkspaces(context: AppContext): Promise<any> {
  try {
    let formattedWorkspaces: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage ? `workspaces?limit=100&offset=${nextPage}` : `workspaces?limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);
      // console.log("result", result);
      // `result.data` is the array
      const workspaces = Array.isArray(result?.data?.data) ? result.data.data : result.data; // your wrapper returns data directly

      const mapped = workspaces.map((ws: any) => ({
        label: ws.name ?? "Unnamed Workspace",
        value: ws.gid,
      }));

      formattedWorkspaces.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return formattedWorkspaces;
  } catch (error) {
    console.error("❌ Error fetching Asana workspaces:", error);
    return {
      statusCode: 500,
      data: { error: "Failed to fetch Asana workspaces" },
    };
  }
}
async function getAllTags(context: AppContext): Promise<any[]> {
  try {
    const workspace_id = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    if (!workspace_id) {
      throw new Error("Workspace ID is required.");
    }

    let allTags: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `workspaces/${workspace_id}/tags?limit=100&offset=${nextPage}`
        : `workspaces/${workspace_id}/tags?limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      // Accept both:
      // result.data = []
      // result.data = { data:[], next_page:{} }
      const tags = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = tags.map((tag: any) => ({
        label: tag.name ?? "Unnamed Tag",
        value: tag.gid,
      }));

      allTags.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allTags; // ✔ final output
  } catch (error) {
    console.error("❌ Error fetching Asana tags:", error);
    return [];
  }
}

async function getAllTags2(context: AppContext): Promise<any[]> {
  try {
    const workspace_id = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    let allTags: any[] = [];
    let nextPage: string | null = null;

    const fetchTags = async (endpoint: string) => {
      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      const tags = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = tags.map((tag: any) => ({
        label: tag.name ?? "Unnamed Tag",
        value: tag.gid,
      }));

      allTags.push(...mapped);

      return result?.data?.next_page?.offset ?? null;
    };

    // ---------------------------------------------------------
    // 1️⃣ If WORKSPACE ID AVAILABLE → fetch workspace tags
    // ---------------------------------------------------------
    if (workspace_id) {
      do {
        const endpoint = nextPage
          ? `workspaces/${workspace_id}/tags?limit=100&offset=${nextPage}`
          : `workspaces/${workspace_id}/tags?limit=100`;

        nextPage = await fetchTags(endpoint);
      } while (nextPage);

      return allTags;
    }

    // ---------------------------------------------------------
    // 2️⃣ If NO WORKSPACE → GLOBAL TAG SEARCH
    // ---------------------------------------------------------
    nextPage = null;
    do {
      const endpoint = nextPage ? `tags?limit=100&offset=${nextPage}` : `tags?limit=100`;

      nextPage = await fetchTags(endpoint);
    } while (nextPage);

    return allTags;
  } catch (error) {
    console.error("❌ Error fetching Asana tags:", error);
    return [];
  }
}

async function getAllUsersForWorkspace(context: AppContext): Promise<any[]> {
  try {
    const workspace_id = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    if (!workspace_id) {
      throw new Error("Workspace ID is required.");
    }

    let allUsers: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `workspaces/${workspace_id}/users?limit=100&offset=${nextPage}`
        : `workspaces/${workspace_id}/users?limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      const users = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = users.map((user: any) => ({
        label: user.name ?? "Unnamed User",
        value: user.gid,
      }));

      allUsers.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allUsers;
  } catch (error) {
    console.error("❌ Error fetching Asana users:", error);
    return [];
  }
}
async function getAllUsersGlobally(context: AppContext): Promise<any[]> {
  try {
    let allUsers: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage ? `users?limit=100&offset=${nextPage}` : `users`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);
      // console.log("users", result);

      // Result can be:
      // { data: [] }
      // OR []
      const users = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = users.map((user: any) => ({
        label: user.name ?? "Unnamed User",
        value: user.gid,
      }));

      allUsers.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allUsers;
  } catch (error) {
    console.error("❌ Error fetching global Asana users:", error);
    return [];
  }
}

async function getAllTaskTemplates(context: AppContext): Promise<any[]> {
  try {
    const projectID = context.payload.data?.project_id || context.payload.config_fields?.project_id;

    if (!projectID) {
      throw new Error("Project ID is required.");
    }

    let allTemplates: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `task_templates?project=${projectID}&limit=100&offset=${nextPage}`
        : `task_templates?project=${projectID}&limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      // Handle API wrapper
      const templates = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = templates.map((tpl: any) => ({
        label: tpl.name ?? "Unnamed Template",
        value: tpl.gid,
      }));

      allTemplates.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allTemplates; // return as array only
  } catch (error) {
    console.error("❌ Error fetching task templates:", error);
    return [];
  }
}

async function getAllTeams(context: AppContext): Promise<any[]> {
  try {
    // Workspace is required to fetch teams
    const workspaceID = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    if (!workspaceID) {
      throw new Error("Workspace ID is required.");
    }

    let allTeams: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `workspaces/${workspaceID}/teams?limit=100&offset=${nextPage}`
        : `workspaces/${workspaceID}/teams?limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      // Asana sometimes nests data → extract safely
      const teams = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = teams.map((team: any) => ({
        label: team.name ?? "Unnamed Team",
        value: team.gid,
      }));

      allTeams.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allTeams;
  } catch (error) {
    console.error("❌ Error fetching Asana teams:", error);
    return [];
  }
}

async function getAllAssigneeSections(context: AppContext): Promise<any[]> {
  try {
    const assignee = context.payload.data?.assignee || context.payload.config_fields?.assignee;

    const workspace_id = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    if (!assignee || !workspace_id) {
      throw new Error("Assignee and Workspace ID are required.");
    }

    // ------------------------------------------
    // 1. Get My Tasks project (user_task_list)
    // ------------------------------------------
    const userTaskEndpoint = `users/${assignee}/user_task_list?workspace=${workspace_id}`;
    const userTaskResult: any = await makeAsanaRequest(context, "GET", userTaskEndpoint);
    // console.log(userTaskResult);

    const userTaskListGid = userTaskResult?.data?.gid;
    if (!userTaskListGid) {
      throw new Error("User task list not found.");
    }

    // ------------------------------------------
    // 2. Fetch sections under My Tasks project
    // ------------------------------------------
    let allSections: any[] = [];
    let nextPage: string | null = null;

    do {
      const endpoint = nextPage
        ? `projects/${userTaskListGid}/sections?limit=100&offset=${nextPage}`
        : `projects/${userTaskListGid}/sections?limit=100`;

      const result: any = await makeAsanaRequest(context, "GET", endpoint);

      // Support both styles:
      const sections = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

      const mapped = sections.map((s: any) => ({
        label: s.name,
        value: s.gid,
      }));

      allSections.push(...mapped);

      nextPage = result?.data?.next_page?.offset ?? null;
    } while (nextPage);

    return allSections; // return only array
  } catch (error) {
    console.error("❌ Error fetching assignee sections:", error);
    return [];
  }
}
async function buildProjectOutputSchema(context: AppContext): Promise<any[]> {
  try {
    let projectIds: any = context.payload.config_fields.project_id;

    if (!projectIds) {
      throw new Error("project_id is required");
    }

    // Normalize projectIds → always array
    if (!Array.isArray(projectIds)) {
      projectIds = [projectIds];
    }

    // -------------------------------------------
    // 1. Fetch Base Sample Task (from FIRST project)
    // -------------------------------------------
    const firstProjectId = projectIds[0];

    const optFields = `actual_time_minutes,approval_status,assignee,assignee.name,assignee_section,assignee_section.name,assignee_status,completed,completed_at,completed_by,completed_by.name,created_at,created_by,custom_fields,custom_fields.asana_created_field,custom_fields.created_by,custom_fields.created_by.name,custom_fields.currency_code,custom_fields.custom_label,custom_fields.custom_label_position,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.default_access_level,custom_fields.description,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.format,custom_fields.has_notifications_enabled,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.is_global_to_workspace,custom_fields.is_value_read_only,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.people_value,custom_fields.people_value.name,custom_fields.precision,custom_fields.privacy_setting,custom_fields.reference_value,custom_fields.reference_value.name,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,custom_type,custom_type.name,custom_type_status_option,custom_type_status_option.name,dependencies,dependents,due_at,due_on,external,external.data,followers,followers.name,hearted,hearts,hearts.user,hearts.user.name,html_notes,is_rendered_as_separator,liked,likes,likes.user,likes.user.name,memberships,memberships.project,memberships.project.name,memberships.section,memberships.section.name,modified_at,name,notes,num_hearts,num_likes,num_subtasks,parent,parent.created_by,parent.name,parent.resource_subtype,permalink_url,projects,projects.name,resource_subtype,start_at,start_on,tags,tags.name,workspace,workspace.name`;

    const firstEndpoint = `projects/${firstProjectId}/tasks?opt_fields=${optFields}`;

    const firstResponse = await makeAsanaRequest(context, "GET", firstEndpoint);

    if (!firstResponse?.data || !Array.isArray(firstResponse.data) || firstResponse.data.length === 0) {
      throw new Error(`No sample task found in project ${firstProjectId}`);
    }

    let baseTask = firstResponse.data[0];

    if (!Array.isArray(baseTask.custom_fields)) {
      baseTask.custom_fields = [];
    }

    // -------------------------------------------
    // 2. Collect Custom Fields From ALL Projects
    // -------------------------------------------
    const customFieldMap: Record<string, any> = {};

    for (const pid of projectIds) {
      let nextPage: string | null = null;

      do {
        const cfEndpoint = nextPage
          ? `projects/${pid}/custom_field_settings?limit=100&offset=${nextPage}`
          : `projects/${pid}/custom_field_settings?limit=100`;

        const cfResponse: any = await makeAsanaRequest(context, "GET", cfEndpoint);

        const settings: any = Array.isArray(cfResponse?.data) ? cfResponse.data : cfResponse?.data?.data || [];

        for (const s of settings) {
          const field = s.custom_field;

          if (!field?.gid) continue;

          // Add only once (avoid duplicates)
          customFieldMap[field.gid] = field;
        }

        nextPage = cfResponse?.data?.next_page?.offset ?? null;
      } while (nextPage);
    }

    // -------------------------------------------
    // 3. Merge all custom-field objects into baseTask.custom_fields
    // -------------------------------------------
    for (const gid of Object.keys(customFieldMap)) {
      const exists = baseTask.custom_fields.some((f: any) => f.gid === gid);
      if (!exists) {
        baseTask.custom_fields.push(customFieldMap[gid]);
      }
    }

    // -------------------------------------------
    // 4. Flatten schema from merged task object
    // -------------------------------------------
    const schema = flattenAndGenerateSchema(baseTask);

    return schema;
  } catch (error: any) {
    console.error("❌ buildProjectOutputSchema Error:", error);
    throw new Error(error?.message || "Failed to build project output schema");
  }
}
async function getAllCustomFieldsForProject(context: AppContext): Promise<any[]> {
  try {
    let project_ids: any = context.payload.data?.project_id || context.payload.config_fields?.project_id;

    if (!project_ids) {
      throw new Error("Project ID is required.");
    }

    // Normalize into array (supports string, CSV, array)
    if (typeof project_ids === "string") {
      project_ids = project_ids
        .split(",") // handle CSV
        .map((id) => id.trim()) // remove whitespace
        .filter(Boolean); // remove empty entries
    }

    if (Array.isArray(project_ids)) {
      project_ids = project_ids
        .flatMap((id) =>
          typeof id === "string"
            ? id.split(",") // split CSV inside array
            : [String(id)]
        )
        .map((id) => id.trim())
        .filter(Boolean);
    }

    // Final validation
    if (!Array.isArray(project_ids) || project_ids.length === 0) {
      throw new Error("Invalid project_id format.");
    }

    const allFields: Record<string, any> = {};

    for (const projectId of project_ids) {
      let nextPage: string | null = null;

      do {
        const endpoint = nextPage
          ? `projects/${projectId}/custom_field_settings?limit=100&offset=${nextPage}`
          : `projects/${projectId}/custom_field_settings?limit=100`;

        const result: any = await makeAsanaRequest(context, "GET", endpoint);

        const settings = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

        for (const s of settings) {
          const field = s.custom_field;
          if (!field?.gid) continue;

          // Avoid duplicates
          if (allFields[field.gid]) continue;

          const schemaField: any = {
            name: `custom_fields.${field.gid}`,
            label: field.name,
            optional: true,
          };

          // ENUM
          if (field.type === "enum") {
            schemaField.type = "string";
            schemaField.control_type = "select";
            schemaField.pick_list = (field.enum_options || []).map((o: any) => ({
              label: o.name,
              value: o.gid,
            }));
          }

          // TEXT
          else if (field.type === "text") {
            schemaField.type = "string";
            schemaField.control_type = "text";
          }

          // NUMBER
          else if (field.type === "number") {
            schemaField.type = "number";
            schemaField.control_type = "number";
          }

          // DATE
          else if (field.type === "date") {
            schemaField.type = "string";
            schemaField.control_type = "date";
          }

          // DEFAULT
          else {
            schemaField.type = "string";
            schemaField.control_type = "text";
          }

          allFields[field.gid] = schemaField;
        }

        nextPage = result?.data?.next_page?.offset ?? null;
      } while (nextPage);
    }

    return Object.values(allFields);
  } catch (err) {
    console.error("❌ Error:", err);
    return [];
  }
}

async function getAllCustomFieldsForWorkspaceOrTeam(context: AppContext): Promise<any[]> {
  try {
    const workspaceID = context.payload.data?.workspace_id || context.payload.config_fields?.workspace_id;

    const teamID = context.payload.data?.team_id || context.payload.config_fields?.team_id;

    // Asana: Custom fields are attached to a TEAM or WORKSPACE
    const endpoint = teamID
      ? `teams/${teamID}/custom_fields?limit=100`
      : `workspaces/${workspaceID}/custom_fields?limit=100`;

    const result: any = await makeAsanaRequest(context, "GET", endpoint);

    const fields = Array.isArray(result?.data) ? result.data : result?.data?.data || [];

    return fields.map((field: any) => {
      const base = {
        name: `custom_fields.${field.gid}`,
        label: field.name,
        optional: true,
      };

      // ENUM FIELD
      if (field.type === "enum") {
        return {
          ...base,
          type: "string",
          control_type: "select",
          pick_list: (field.enum_options || []).map((o: any) => ({
            label: o.name,
            value: o.gid,
          })),
        };
      }

      // MULTI-ENUM
      if (field.type === "multi_enum") {
        return {
          ...base,
          type: "array",
          control_type: "multiselect",
          pick_list: (field.enum_options || []).map((o: any) => ({
            label: o.name,
            value: o.gid,
          })),
        };
      }

      // NUMBER FIELD
      if (field.type === "number") {
        return {
          ...base,
          type: "number",
          control_type: "number",
        };
      }

      // TEXT FIELD
      if (field.type === "text") {
        return {
          ...base,
          type: "string",
          control_type: "text",
        };
      }

      // DATE FIELD
      if (field.type === "date") {
        return {
          ...base,
          type: "string",
          control_type: "date",
        };
      }

      // DEFAULT FALLBACK
      return {
        ...base,
        type: "string",
        control_type: "text",
      };
    });
  } catch (error) {
    console.error("❌ Error fetching custom fields:", error);
    return [];
  }
}

async function getProjectTemplateById(context: AppContext): Promise<any> {
  const template_gid = context.payload.config_fields.project_template_id;
  // if (!template_gid) return null;

  const endpoint =
    `project_templates/${template_gid}` +
    `?opt_fields=` +
    [
      "name",
      "description",
      "html_description",
      "team",
      "team.name",
      "public",
      "color",
      "owner",
      "owner.name",

      // Requested dates
      "requested_dates",
      "requested_dates.gid",
      "requested_dates.name",
      "requested_dates.description",

      // Requested roles
      "requested_roles",
      "requested_roles.gid",
      "requested_roles.name",
      "requested_roles.access_level",
      "requested_roles.description",
    ].join(",");

  try {
    const response = await makeAsanaRequest(context, "GET", endpoint);
    // console.log("response", response);

    if (response?.data?.error || response?.data?.errors) {
      return null;
    }

    return response?.data || null;
  } catch (error) {
    console.error("Error fetching project template:", error);
    return null;
  }
}
async function getAllProjectTemplates(context: AppContext): Promise<any> {
  try {
    const team = context.payload.config_fields.team_id;

    const endpoint = `project_templates?team=${team}` + `&opt_fields=gid,name`;

    const response = await makeAsanaRequest(context, "GET", endpoint);

    const templates: any = response?.data || [];

    return templates.map((template: any) => ({
      label: template.name || `Template ${template.gid}`,
      value: template.gid,
    }));
  } catch (error) {
    console.error("Error fetching project templates:", error);
    return [];
  }
}

async function uploadAttachmentToAsana(
  context: any,
  parentGid: string,
  fileName: string,
  fileBase64?: string,
  fileUrl?: string
) {
  let blob: Blob;

  // 1. If URL → download file
  if (fileUrl) {
    const response = await fetch(fileUrl);
    // console.log("File URL Response", response);
    if (!response.ok) {
      throw new Error("Failed to download attachment from URL");
    }
    blob = await response.blob();
  }

  // 2. If Base64 → decode into Blob
  else if (fileBase64) {
    const buffer = Buffer.from(fileBase64, "base64");
    blob = new Blob([buffer]); // correct: do not force MIME type
  } else {
    throw new Error("Either fileBase64 or fileUrl must be provided");
  }

  // 3. Encode filename for Unicode safety
  const safeFileName = encodeURIComponent(fileName);

  // 4. Build FormData
  const form = new FormData();
  form.append("parent", parentGid);
  form.append("file", blob, safeFileName);

  // 5. Send to Asana
  const res = await fetch("https://app.asana.com/api/1.0/attachments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${context.payload.auth.access_token}`,
    },
    body: form,
  });
  // console.log("Final Resposne", res);

  const text = await res.text();

  try {
    return { statusCode: res.status, data: JSON.parse(text) };
  } catch {
    return { statusCode: res.status, data: text };
  }
}

async function uploadExternalAttachment(context: any, parentGid: string, external_url: string, external_name: string) {
  const form = new FormData();
  form.append("resource_subtype", "external");
  form.append("parent", parentGid);
  form.append("url", external_url);
  form.append("name", external_name);

  const res = await fetch("https://app.asana.com/api/1.0/attachments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${context.payload.auth.access_token}`,
    },
    body: form,
  });

  const text = await res.text();
  return normalizeAsanaResponse(res.status, text);
}

async function uploadFileToAsana(
  context: any,
  parentGid: string,
  fileName: string,
  fileBase64?: string,
  fileUrl?: string
) {
  let blob: Blob;

  // URL download
  if (fileUrl) {
    const response = await fetch(fileUrl);
    if (!response.ok) {
      return {
        statusCode: response.status,
        data: { error: "Failed to download file from URL" },
      };
    }
    blob = await response.blob();
  }
  // Base64 decode
  else if (fileBase64) {
    const buffer = Buffer.from(fileBase64, "base64");
    blob = new Blob([buffer]);
  } else {
    return {
      statusCode: 400,
      data: { error: "Provide file_url or file_base64" },
    };
  }

  // Build FormData
  const form = new FormData();
  form.append("parent", parentGid);
  form.append("file", blob, encodeURIComponent(fileName));

  // POST → Asana
  const res = await fetch("https://app.asana.com/api/1.0/attachments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${context.payload.auth.access_token}`,
    },
    body: form,
  });

  const text = await res.text();
  return normalizeAsanaResponse(res.status, text);
}
function normalizeAsanaResponse(status: number, rawText: string) {
  let parsed: any;

  try {
    parsed = rawText ? JSON.parse(rawText) : {};
  } catch {
    parsed = rawText;
  }

  // If Asana returns { data: {...} }
  if (parsed?.data) {
    return {
      statusCode: status,
      data: parsed.data,
    };
  }

  // If Asana returns errors
  return {
    statusCode: status,
    data: parsed,
  };
}

const actionsMap: any = {
  create_task: {
    id: "create_task",
    name: "Create Task",
    title: "Create Task",
    subtitle: "Create a new task inside a project or workspace.",
    description:
      "Creates a new task in Asana with options such as assignee, notes, due date, custom fields, followers, and more.",
    help: "Provide the required fields like Task Name and Workspace or Project ID to create a new Asana task.",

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
    pick_lists: {
      getAllProject,
      getAllProjectSection,
      getAllAssigneeSections,
    },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const TagsDropDown = await getAllTags(context);
        const userDropDwon = await getAllUsersForWorkspace(context);

        // const customFields = await getAllCustomFieldsForProject(context);
        // console.log("customFields===>", customFields);

        // const customFieldSchema = buildCustomFieldSchema(customFields);
        // console.log("customFieldSchema===>", customFieldSchema);
        const customFieldSchema = await getAllCustomFieldsForProject(context);

        const approvalStatusOption = [
          { label: "Pending", value: "pending" },
          { label: "Approved", value: "approved" },
          { label: "Rejected", value: "rejected" },
          { label: "Changes Requestedst", value: "changes_requested" },
        ];
        const assigneeStatusOption = [
          { label: "Today", value: "today" },
          { label: "Later", value: "later" },
          { label: "Upcoming", value: "upcoming" },
          { label: "New", value: "new" },
          { label: "Inbox", value: "inbox" },
        ];
        const booleanOption = [
          { label: "True", value: "true" },
          { label: "False", value: "false" },
        ];
        // const
        return [
          {
            name: "name",
            label: "Name",
            type: "string",

            optional: false,
          },
          {
            name: "resource_subtype",
            label: "Resource SubType",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "default_task", value: "default_task" },
              { label: "milestone", value: "milestone" },
              { label: "approval", value: "approval" },
            ],
            optional: true,
          },
          {
            name: "approval_status",
            label: "Approval Status",
            type: "string",
            control_type: "select",
            pick_list: approvalStatusOption,
            optional: true,
          },
          {
            name: "assignee_status",
            label: "Assigness Status",
            type: "string",
            control_type: "select",
            pick_list: assigneeStatusOption,
            optional: true,
          },
          {
            name: "completed",
            label: "Completed",
            type: "string",
            control_type: "select",
            pick_list: booleanOption,
            optional: true,
          },
          {
            name: "due_at",
            label: "Due At",
            type: "string",
            hint: " ISO 8601 Format",

            optional: true,
          },
          {
            name: "due_on",
            label: "Due On",
            hint: "(YYYY-MM-DD)",
            type: "string",

            optional: true,
          },
          {
            name: "start_at",
            label: "Start At",
            type: "string",
            hint: " ISO 8601 Format",

            optional: true,
          },
          {
            name: "start_on",
            label: "Start On",
            hint: "(YYYY-MM-DD)",
            type: "string",

            optional: true,
          },
          {
            name: "html_notes",
            label: "Html Notes",
            type: "string",

            optional: true,
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",

            optional: true,
          },
          {
            name: "liked",
            label: "Liked",
            type: "string",
            control_type: "select",
            pick_list: booleanOption,

            optional: true,
          },
          {
            name: "assignee",
            label: "Assignee",
            type: "string",
            control_type: "select",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          {
            name: "assignee_section",
            label: "Assignee Section",
            type: "string",
            control_type: "select",
            dependentTo: ["assignee"],
            function: "getAllAssigneeSections",
            optional: true,
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          {
            name: "parent",
            label: "Parent Task ID",

            type: "string",

            optional: true,
          },
          {
            name: "tags",
            label: "Tags",
            type: "array",
            control_type: "multiselect",
            pick_list: TagsDropDown, //dropdown
            optional: true,
          },

          ...customFieldSchema,
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const outputSchema = await getOutputTaskSchema2(context);

        return [...outputSchema];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const config = context.payload.config_fields;
        const data = context.payload.data;

        const workspace_id = config.workspace_id;
        const project_id = config.project_id;
        const section_gid = config.section_gid;

        if (!workspace_id || !project_id) {
          return {
            statusCode: 400,
            data: { error: "Workspace ID and Project ID are required." },
          };
        }

        // ---------------------------
        // 1. Extract core task fields
        // ---------------------------
        const {
          name,
          resource_subtype,
          approval_status,
          assignee_status,
          completed,
          due_at,
          due_on,
          start_at,
          start_on,
          html_notes,
          notes,
          liked,
          assignee,
          followers,
          assignee_section,
          parent,
          tags,
          ...rest // custom fields will be inside this
        } = data;

        // ---------------------------
        // 2. Process Followers
        // ---------------------------
        let followerList: string[] | undefined = undefined;
        if (Array.isArray(followers)) {
          followerList = followers.map((f) => f);
        }

        // ---------------------------
        // 3. Process Tags
        //    (Asana expects array of tag gids)
        // ---------------------------
        let tagList: string[] | undefined = undefined;
        if (Array.isArray(tags)) tagList = tags;
        else if (typeof tags === "string") tagList = [tags];

        // ---------------------------
        // 4. Extract Custom Fields
        //    custom fields come from getAllCustomFieldsForProject()
        // ---------------------------
        const custom_fields: Record<string, any> = {};

        for (const key of Object.keys(rest)) {
          if (key.startsWith("custom_fields.")) {
            const gid = key.replace("custom_fields.", "");
            custom_fields[gid] = rest[key];
          }
        }

        // ---------------------------
        // 5. Build final payload
        // ---------------------------
        // let projectList: string[] | undefined = undefined;
        // if (Array.isArray(project_id)) {
        //   projectList = project_id.map((f) => f);
        // }

        let projectsData = [project_id];
        const payload: any = {
          data: {
            name,
            projects: projectsData,
            workspace: workspace_id,
            notes,
            html_notes,
            custom_fields: custom_fields,
          },
        };

        if (resource_subtype) payload.data.resource_subtype = resource_subtype;
        if (approval_status) payload.data.approval_status = approval_status;
        if (assignee_status) payload.data.assignee_status = assignee_status;
        if (completed) payload.data.completed = completed === "true";
        if (due_at) payload.data.due_at = due_at;
        if (due_on) payload.data.due_on = due_on;
        if (start_at) payload.data.start_at = start_at;
        if (start_on) payload.data.start_on = start_on;
        if (assignee) payload.data.assignee = assignee;
        if (followers) payload.data.followers = followerList;
        if (tags) payload.data.tags = tagList;
        if (parent) payload.data.parent = parent;
        if (liked) payload.data.liked = liked === "true";
        if (assignee_section) payload.data.assignee_section = assignee_section;

        // ------------------------------------
        // 6. Create task
        // ------------------------------------

        const endpoint = `tasks?opt_fields=actual_time_minutes,approval_status,assignee,assignee.name,assignee_section,assignee_section.name,assignee_status,completed,completed_at,completed_by,completed_by.name,created_at,created_by,custom_fields,custom_fields.asana_created_field,custom_fields.created_by,custom_fields.created_by.name,custom_fields.currency_code,custom_fields.custom_label,custom_fields.custom_label_position,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.default_access_level,custom_fields.description,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.format,custom_fields.has_notifications_enabled,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.is_global_to_workspace,custom_fields.is_value_read_only,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.people_value,custom_fields.people_value.name,custom_fields.precision,custom_fields.privacy_setting,custom_fields.reference_value,custom_fields.reference_value.name,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,custom_type,custom_type.name,custom_type_status_option,custom_type_status_option.name,dependencies,dependents,due_at,due_on,external,external.data,followers,followers.name,hearted,hearts,hearts.user,hearts.user.name,html_notes,is_rendered_as_separator,liked,likes,likes.user,likes.user.name,memberships,memberships.project,memberships.project.name,memberships.section,memberships.section.name,modified_at,name,notes,num_hearts,num_likes,num_subtasks,parent,parent.created_by,parent.name,parent.resource_subtype,permalink_url,projects,projects.name,resource_subtype,start_at,start_on,tags,tags.name,workspace,workspace.name`;

        const createResult = await makeAsanaRequest(context, "POST", endpoint, payload);
        if (createResult?.data?.error || createResult?.data?.errors) {
          return createResult;
        }

        return {
          statusCode: createResult.statusCode,
          data: createResult.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Task");
      }
    },
  },
  create_sub_task: {
    id: "create_sub_task",
    name: "Create Subtask",
    title: "Create Subtask",
    subtitle: "Create a new subtask under an existing task.",
    description:
      "Creates a subtask inside an existing Asana task with fields like name, notes, assignee, due date, and more.",
    help: "Provide the Parent Task ID along with Subtask Name. Optional fields include assignee, notes, due date, and custom fields.",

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
    pick_lists: {
      getAllProject,
      getAllProjectSection,
      getAllAssigneeSections,
    },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const TagsDropDown = await getAllTags(context);
        const userDropDwon = await getAllUsersForWorkspace(context);
        const customFieldSchema = await getAllCustomFieldsForProject(context);

        const approvalStatusOption = [
          { label: "Pending", value: "pending" },
          { label: "Approved", value: "approved" },
          { label: "Rejected", value: "rejected" },
          { label: "Changes Requestedst", value: "changes_requested" },
        ];
        const assigneeStatusOption = [
          { label: "Today", value: "today" },
          { label: "Later", value: "later" },
          { label: "Upcoming", value: "upcoming" },
          { label: "New", value: "new" },
          { label: "Inbox", value: "inbox" },
        ];
        const booleanOption = [
          { label: "True", value: "true" },
          { label: "False", value: "false" },
        ];
        // const

        return [
          {
            name: "task_gid",
            label: "Task ID",
            type: "string",

            optional: false,
          },
          {
            name: "name",
            label: "Name",
            type: "string",

            optional: false,
          },
          {
            name: "resource_subtype",
            label: "Resource SubType",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "default_task", value: "default_task" },
              { label: "milestone", value: "milestone" },
              { label: "approval", value: "approval" },
            ],
            optional: true,
          },
          {
            name: "approval_status",
            label: "Approval Status",
            type: "string",
            control_type: "select",
            pick_list: approvalStatusOption,
            optional: true,
          },
          {
            name: "assignee_status",
            label: "Assigness Status",
            type: "string",
            control_type: "select",
            pick_list: assigneeStatusOption,
            optional: true,
          },
          {
            name: "completed",
            label: "Completed",
            type: "string",
            control_type: "select",
            pick_list: booleanOption,
            optional: true,
          },
          {
            name: "due_at",
            label: "Due At",
            type: "string",
            hint: " ISO 8601 Format",

            optional: true,
          },
          {
            name: "due_on",
            label: "Due On",
            hint: "(YYYY-MM-DD)",
            type: "string",

            optional: true,
          },
          {
            name: "start_at",
            label: "Start At",
            type: "string",
            hint: " ISO 8601 Format",

            optional: true,
          },
          {
            name: "start_on",
            label: "Start On",
            hint: "(YYYY-MM-DD)",
            type: "string",

            optional: true,
          },
          {
            name: "html_notes",
            label: "Html Notes",
            type: "string",

            optional: true,
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",

            optional: true,
          },
          {
            name: "liked",
            label: "Liked",
            type: "string",
            control_type: "select",
            pick_list: booleanOption,

            optional: true,
          },
          {
            name: "assignee",
            label: "Assignee",
            type: "string",
            control_type: "select",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          {
            name: "assignee_section",
            label: "Assignee Section",
            type: "string",
            control_type: "select",
            dependentTo: ["assignee"],
            function: "getAllAssigneeSections",
            optional: true,
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          {
            name: "parent",
            label: "Parent Task ID",

            type: "string",

            optional: true,
          },
          {
            name: "tags",
            label: "Tags",
            type: "array",
            control_type: "multiselect",
            pick_list: TagsDropDown, //dropdown
            optional: true,
          },

          ...customFieldSchema,
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const outputSchema = await getOutputTaskSchema2(context);

        return [...outputSchema];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const config = context.payload.config_fields;
        const data = context.payload.data;

        const workspace_id = config.workspace_id;
        const project_id = config.project_id;
        const section_gid = config.section_gid;

        if (!workspace_id || !project_id) {
          return {
            statusCode: 400,
            data: { error: "Workspace ID and Project ID are required." },
          };
        }
        const {
          task_gid,
          name,
          resource_subtype,
          approval_status,
          assignee_status,
          completed,
          due_at,
          due_on,
          start_at,
          start_on,
          html_notes,
          notes,
          liked,
          assignee,
          followers,
          assignee_section,
          parent,
          tags,
          ...rest // custom fields will be inside this
        } = data;

        let followerList: string[] | undefined = undefined;
        if (Array.isArray(followers)) {
          followerList = followers.map((f) => f);
        }

        let tagList: string[] | undefined = undefined;
        if (Array.isArray(tags)) tagList = tags;
        else if (typeof tags === "string") tagList = [tags];

        const custom_fields: Record<string, any> = {};

        for (const key of Object.keys(rest)) {
          if (key.startsWith("custom_fields.")) {
            const gid = key.replace("custom_fields.", "");
            custom_fields[gid] = rest[key];
          }
        }
        let projectList: string[] | undefined = undefined;
        if (Array.isArray(project_id)) {
          projectList = project_id.map((f) => f);
        }

        const payload: any = {
          data: {
            name,
            projects: projectList,
            workspace: workspace_id,
            notes,
            html_notes,
            custom_fields: custom_fields,
          },
        };

        if (resource_subtype) payload.data.resource_subtype = resource_subtype;
        if (approval_status) payload.data.approval_status = approval_status;
        if (assignee_status) payload.data.assignee_status = assignee_status;
        if (completed) payload.data.completed = completed === "true";
        if (due_at) payload.data.due_at = due_at;
        if (due_on) payload.data.due_on = due_on;
        if (start_at) payload.data.start_at = start_at;
        if (start_on) payload.data.start_on = start_on;
        if (assignee) payload.data.assignee = assignee;
        if (followerList) payload.data.followers = followerList;
        if (tagList) payload.data.tags = tagList;
        if (parent) payload.data.parent = parent;
        if (liked) payload.data.liked = liked === "true";
        if (assignee_section) payload.data.assignee_section = assignee_section;

        const endpoint = `tasks/${task_gid}/subtasks?opt_fields=actual_time_minutes,approval_status,assignee,assignee.name,assignee_section,assignee_section.name,assignee_status,completed,completed_at,completed_by,completed_by.name,created_at,created_by,custom_fields,custom_fields.asana_created_field,custom_fields.created_by,custom_fields.created_by.name,custom_fields.currency_code,custom_fields.custom_label,custom_fields.custom_label_position,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.default_access_level,custom_fields.description,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.format,custom_fields.has_notifications_enabled,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.is_global_to_workspace,custom_fields.is_value_read_only,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.people_value,custom_fields.people_value.name,custom_fields.precision,custom_fields.privacy_setting,custom_fields.reference_value,custom_fields.reference_value.name,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,custom_type,custom_type.name,custom_type_status_option,custom_type_status_option.name,dependencies,dependents,due_at,due_on,external,external.data,followers,followers.name,hearted,hearts,hearts.user,hearts.user.name,html_notes,is_rendered_as_separator,liked,likes,likes.user,likes.user.name,memberships,memberships.project,memberships.project.name,memberships.section,memberships.section.name,modified_at,name,notes,num_hearts,num_likes,num_subtasks,parent,parent.created_by,parent.name,parent.resource_subtype,permalink_url,projects,projects.name,resource_subtype,start_at,start_on,tags,tags.name,workspace,workspace.name`;

        const createResult = await makeAsanaRequest(context, "POST", endpoint, payload);
        // console.log("createdResult", createResult);
        if (createResult?.data?.error || createResult?.data?.errors) {
          return createResult;
        }

        return {
          statusCode: createResult.statusCode,
          data: createResult.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Sub Task");
      }
    },
  },
  find_task: {
    id: "find_task",
    name: "Find Task",
    title: "Find Task",
    subtitle: "Find a task by its Task ID.",
    description: "Retrieves task details from Asana using the provided Task ID.",
    help: "Enter a valid Task ID (for example, '120987654321') to fetch its details from Asana.",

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
    pick_lists: {
      getAllProject,
      getAllProjectSection,
      getAllAssigneeSections,
    },
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (): Promise<any> => {
        return [
          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const outputSchema = await getOutputTaskSchema2(context);

        return [
          {
            name: "dataFound",
            label: "Data Found",
            type: "string",
            control_type: "text",
            optional: true,
          },
          ...outputSchema,
        ];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_id } = context.payload.data;
        if (!task_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        const endpoint = `tasks/${task_id}?opt_fields=actual_time_minutes,approval_status,assignee,assignee.name,assignee_section,assignee_section.name,assignee_status,completed,completed_at,completed_by,completed_by.name,created_at,created_by,custom_fields,custom_fields.asana_created_field,custom_fields.created_by,custom_fields.created_by.name,custom_fields.currency_code,custom_fields.custom_label,custom_fields.custom_label_position,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.default_access_level,custom_fields.description,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.format,custom_fields.has_notifications_enabled,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.is_global_to_workspace,custom_fields.is_value_read_only,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.people_value,custom_fields.people_value.name,custom_fields.precision,custom_fields.privacy_setting,custom_fields.reference_value,custom_fields.reference_value.name,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,custom_type,custom_type.name,custom_type_status_option,custom_type_status_option.name,dependencies,dependents,due_at,due_on,external,external.data,followers,followers.name,hearted,hearts,hearts.user,hearts.user.name,html_notes,is_rendered_as_separator,liked,likes,likes.user,likes.user.name,memberships,memberships.project,memberships.project.name,memberships.section,memberships.section.name,modified_at,name,notes,num_hearts,num_likes,num_subtasks,parent,parent.created_by,parent.name,parent.resource_subtype,permalink_url,projects,projects.name,resource_subtype,start_at,start_on,tags,tags.name,workspace,workspace.name`;
        const result = await makeAsanaRequest(context, "GET", endpoint);

        // 3️⃣ Handle explicit API-level errors
        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (error) {
        // 6️⃣ Catch unexpected/runtime errors
        return handleActionError(error, context, "Find Task");
      }
    },
  },
  update_task: {
    id: "update_task",
    name: "Update Task",
    title: "Update Task",
    subtitle: "Update fields of an existing Asana task.",
    description:
      "Updates an existing Asana task by modifying fields such as name, notes, assignee, due dates, custom fields, and more.",
    help: "Provide the Task ID of the task you want to update. You can optionally update fields such as name, notes, assignee, due dates, followers, and custom fields.",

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
    pick_lists: {
      getAllProject,
      getAllProjectSection,
      getAllAssigneeSections,
    },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        //  const TagsDropDown = await getAllTags(context);
        const userDropDwon = await getAllUsersForWorkspace(context);

        const customFieldSchema = await getAllCustomFieldsForProject(context);

        const approvalStatusOption = [
          { label: "Pending", value: "pending" },
          { label: "Approved", value: "approved" },
          { label: "Rejected", value: "rejected" },
          { label: "Changes Requestedst", value: "changes_requested" },
        ];
        const assigneeStatusOption = [
          { label: "Today", value: "today" },
          { label: "Later", value: "later" },
          { label: "Upcoming", value: "upcoming" },
          { label: "New", value: "new" },
          { label: "Inbox", value: "inbox" },
        ];
        const booleanOption = [
          { label: "True", value: "true" },
          { label: "False", value: "false" },
        ];
        // const

        return [
          {
            name: "task_gid",
            label: "Task ID",
            type: "string",

            optional: false,
          },
          {
            name: "name",
            label: "Name",
            type: "string",

            optional: true,
          },
          {
            name: "resource_subtype",
            label: "Resource SubType",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "default_task", value: "default_task" },
              { label: "milestone", value: "milestone" },
              { label: "approval", value: "approval" },
            ],
            optional: true,
          },
          {
            name: "approval_status",
            label: "Approval Status",
            type: "string",
            control_type: "select",
            pick_list: approvalStatusOption,
            optional: true,
          },
          {
            name: "assignee_status",
            label: "Assigness Status",
            type: "string",
            control_type: "select",
            pick_list: assigneeStatusOption,
            optional: true,
          },
          {
            name: "completed",
            label: "Completed",
            type: "string",
            control_type: "select",
            pick_list: booleanOption,
            optional: true,
          },
          {
            name: "due_at",
            label: "Due At",
            type: "string",
            hint: " ISO 8601 Format",

            optional: true,
          },
          {
            name: "due_on",
            label: "Due On",
            hint: "(YYYY-MM-DD)",
            type: "string",

            optional: true,
          },
          {
            name: "start_at",
            label: "Start At",
            type: "string",
            hint: "ISO 8601 Format",

            optional: true,
          },
          {
            name: "start_on",
            label: "Start On",
            hint: "(YYYY-MM-DD)",
            type: "string",

            optional: true,
          },
          {
            name: "html_notes",
            label: "Html Notes",
            type: "string",

            optional: true,
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",

            optional: true,
          },
          {
            name: "liked",
            label: "Liked",
            type: "string",
            control_type: "select",
            pick_list: booleanOption,

            optional: true,
          },
          {
            name: "assignee",
            label: "Assignee",
            type: "string",
            control_type: "select",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          {
            name: "assignee_section",
            label: "Assignee Section",
            type: "string",
            control_type: "select",
            dependentTo: ["assignee"],
            function: "getAllAssigneeSections",
            optional: true,
          },

          {
            name: "parent",
            label: "Parent Task ID",
            type: "string",
            optional: true,
          },

          ...customFieldSchema,
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const outputSchema = await getOutputTaskSchema2(context);

        return [...outputSchema];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const config = context.payload.config_fields;
        const data = context.payload.data;

        const workspace_id = config.workspace_id;
        const project_id = config.project_id;

        const {
          task_gid,
          name,
          resource_subtype,
          approval_status,
          assignee_status,
          completed,
          due_at,
          due_on,
          start_at,
          start_on,
          html_notes,
          notes,
          liked,
          assignee,
          removeTag,
          addTag,
          addFollowers,
          removeFollowers,
          assignee_section,
          parent,
          ...rest // custom fields will be inside this
        } = data;

        const custom_fields: Record<string, any> = {};

        for (const key of Object.keys(rest)) {
          if (key.startsWith("custom_fields.")) {
            const gid = key.replace("custom_fields.", "");
            custom_fields[gid] = rest[key];
          }
        }

        const payload: any = {
          data: {
            name,
            // projects: [project_id],
            // workspace: workspace_id,
            notes,
            html_notes,
            custom_fields: custom_fields,
          },
        };

        if (resource_subtype) payload.data.resource_subtype = resource_subtype;
        if (approval_status) payload.data.approval_status = approval_status;
        if (assignee_status) payload.data.assignee_status = assignee_status;
        if (completed) payload.data.completed = completed === "true";
        if (due_at) payload.data.due_at = due_at;
        if (due_on) payload.data.due_on = due_on;
        if (start_at) payload.data.start_at = start_at;
        if (start_on) payload.data.start_on = start_on;
        if (assignee) payload.data.assignee = assignee;

        if (parent) payload.data.parent = parent;
        if (liked) payload.data.liked = liked === "true";
        if (assignee_section) payload.data.assignee_section = assignee_section;

        //   console.log("📤 Asana Create Task Payload:", JSON.stringify(payload, null, 2));

        const endpoint = `tasks/${task_gid}?opt_fields=actual_time_minutes,approval_status,assignee,assignee.name,assignee_section,assignee_section.name,assignee_status,completed,completed_at,completed_by,completed_by.name,created_at,created_by,custom_fields,custom_fields.asana_created_field,custom_fields.created_by,custom_fields.created_by.name,custom_fields.currency_code,custom_fields.custom_label,custom_fields.custom_label_position,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.default_access_level,custom_fields.description,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.format,custom_fields.has_notifications_enabled,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.is_global_to_workspace,custom_fields.is_value_read_only,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.people_value,custom_fields.people_value.name,custom_fields.precision,custom_fields.privacy_setting,custom_fields.reference_value,custom_fields.reference_value.name,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,custom_type,custom_type.name,custom_type_status_option,custom_type_status_option.name,dependencies,dependents,due_at,due_on,external,external.data,followers,followers.name,hearted,hearts,hearts.user,hearts.user.name,html_notes,is_rendered_as_separator,liked,likes,likes.user,likes.user.name,memberships,memberships.project,memberships.project.name,memberships.section,memberships.section.name,modified_at,name,notes,num_hearts,num_likes,num_subtasks,parent,parent.created_by,parent.name,parent.resource_subtype,permalink_url,projects,projects.name,resource_subtype,start_at,start_on,tags,tags.name,workspace,workspace.name`;

        const createResult = await makeAsanaRequest(context, "PUT", endpoint, payload);
        //  console.log("createdResult", createResult);
        if (createResult?.data?.error || createResult?.data?.errors) {
          return createResult;
        }

        return {
          statusCode: createResult.statusCode,
          data: createResult.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Update Task");
      }
    },
  },
  delete_task: {
    id: "delete_task",
    name: "Delete Task",
    title: "Delete Task",
    subtitle: "Delete a task by its Task ID.",
    description: "Deletes a task from Asana using the provided Task ID.",
    help: "Enter a valid Task ID (for example, '120987654321') to delete the task from Asana.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (): Promise<any> => {
        return [
          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        return [
          {
            name: "success",
            label: "Success",
            type: "string",
            control_type: "text",
            optional: true,
          },
          {
            name: "message",
            label: "Message",
            type: "string",
            control_type: "text",
            optional: true,
          },
        ];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_id } = context.payload.data;
        if (!task_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        const endpoint = `tasks/${task_id}`;
        const result = await makeAsanaRequest(context, "DELETE", endpoint);

        // 3️⃣ Handle explicit API-level errors
        if (result.data?.error || result.data?.errors) {
          return result;
        }

        // // 4️⃣ Handle empty or malformed responses
        // if (!result.data || Object.keys(result.data).length === 0) {
        //   return { statusCode: 200, data: { dataFound: false } };
        // }

        // ✅ 5️⃣ Success — Quote found
        const response = {
          success: "true",
          message: "Task Deleted",
        };

        return {
          statusCode: result.statusCode,
          data: response,
        };
      } catch (error) {
        // 6️⃣ Catch unexpected/runtime errors
        return handleActionError(error, context, "Delete Task");
      }
    },
  },
  duplicate_task: {
    id: "duplicate_task",
    name: "Duplicate Task",
    title: "Duplicate Task",
    subtitle: "Duplicate a task by its Task ID.",
    description: "Creates a new task in Asana by duplicating the specified Task ID.",
    help: "Enter a valid Task ID (for example, '120987654321') to duplicate the task in Asana.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (): Promise<any> => {
        const options = [
          { label: "Assignee", value: "assignee" },
          { label: "Attachments", value: "attachments" },
          { label: "Dates", value: "dates" },
          { label: "Dependencies", value: "dependencies" },
          { label: "Followers", value: "followers" },
          { label: "Notes", value: "notes" },
          { label: "Parent", value: "parent" },
          { label: "Projects", value: "projects" },
          { label: "Subtasks", value: "subtasks" },
          { label: "Tags", value: "tags" },
        ];

        return [
          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },
          {
            name: "name",
            label: "Task Name",
            type: "string",
            optional: true,
          },
          {
            name: "include",
            label: "Include",
            type: "array",
            control_type: "multiselect",
            pick_list: options,
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "job",
            resource_subtype: "duplicate_task",
            status: "in_progress",
            new_project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            new_task: {
              gid: "12345",
              resource_type: "task",
              name: "Bug Task",
              resource_subtype: "default_task",
              created_by: {
                gid: "1111",
                resource_type: "user",
              },
            },
            new_project_template: {
              gid: "12345",
              resource_type: "project_template",
              name: "Packing list",
            },
            new_graph_export: {
              gid: "12345",
              resource_type: "graph_export",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/domain_export/7588024658887731/download/ domain_export_2563645399633793_7588024658887731_2023018-201726.json.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Content-Sha256=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host&x-id=GetObject#_=_",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
            new_resource_export: {
              gid: "12345",
              resource_type: "export_request",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/object_export/7588024658887731/download/ object_export_2563645399633793_7588024658887731_2023018-201726.jsonl.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Credential=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_id, include, name } = context.payload.data;

        if (!task_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        // Normalize include: array → comma-separated string
        let includeParam = "";
        if (include) {
          if (Array.isArray(include)) {
            includeParam = include.join(",");
          } else if (typeof include === "string") {
            includeParam = include; // already comma-separated
          }
        }

        // Asana duplicate endpoint
        const endpoint = `tasks/${task_id}/duplicate?opt_fields=new_graph_export,new_graph_export.completed_at,new_graph_export.created_at,new_graph_export.download_url,new_project,new_project.name,new_project_template,new_project_template.name,new_resource_export,new_resource_export.completed_at,new_resource_export.created_at,new_resource_export.download_url,new_task,new_task.created_by,new_task.name,new_task.resource_subtype,new_task_template,new_task_template.name,resource_subtype,status`;

        // Build payload exactly as Asana expects
        const payload: any = {
          data: {},
        };

        if (name) payload.data.name = name;
        if (includeParam) payload.data.include = includeParam;

        // console.log("📤 Asana → Duplicate Task Payload:", payload);

        // POST the request
        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        // console.log("📬 Asana → Duplicate Task Response:", result);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Duplicate Task");
      }
    },
  },
  add_task_to_section: {
    id: "add_task_to_section",
    name: "Add Task to Section",
    title: "Add Task to Section",
    subtitle: "Move or add an Asana task into a specific project section.",
    description: "Adds an existing task to the specified section within an Asana project.",
    help: "Provide the Section ID and Task ID to add the task to the desired section.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    pick_lists: {
      getAllProject,
      getAllProjectSection,
    },
    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },

          {
            name: "section_gid",
            label: "Section ID",
            type: "string",
            control_type: "select",
            dependentTo: ["project_id"],
            function: "getAllProjectSection",
            optional: false,
          },
          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },

          {
            name: "insert_before",
            label: "Insert Before (Task ID)",
            hint: "cannot use with the insert_after",
            type: "string",
            optional: true,
          },
          {
            name: "insert_after",
            label: "Insert After (Task ID)",
            hint: "cannot use with the insert_before",
            type: "string",
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        return [
          {
            name: "success",
            label: "Success",
            type: "string",
            control_type: "text",
            optional: true,
          },
          {
            name: "message",
            label: "Message",
            type: "string",
            control_type: "text",
            optional: true,
          },
        ];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { section_gid, task_id, insert_before, insert_after } = context.payload.data;
        //   const { project_id } = context.payload.config_fields;

        if (!section_gid) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        const endpoint = `sections/${section_gid}/addTask`;

        // Build payload exactly as Asana expects
        const payload: any = {
          data: {},
        };

        if (task_id) payload.data.task = task_id;
        if (insert_after) payload.data.insert_after = insert_after;
        if (insert_before) payload.data.insert_before = insert_before;

        // POST the request
        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        const response = {
          success: "true",
          message: "Task Added",
        };

        return {
          statusCode: result.statusCode,
          data: response,
        };
      } catch (error) {
        return handleActionError(error, context, "Add Task to Section");
      }
    },
  },
  create_task_from_template: {
    id: "create_task_from_template",
    name: "Create Task From Template",
    title: "Create Task From Template",
    subtitle: "Create a new Asana task using a task template.",
    description: "Creates a task in Asana based on a predefined task template within a project.",
    help: "Select a Task Template ID and provide required details to auto-create a task from that template.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    pick_lists: {
      getAllProject,
      getAllTaskTemplates,
    },
    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },

          {
            name: "task_template_gid",
            label: "Task Template ID",
            type: "string",
            control_type: "select",
            dependentTo: ["project_id"],
            function: "getAllTaskTemplates",
            optional: false,
          },
          {
            name: "name",
            label: "Name",
            type: "string",
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "job",
            resource_subtype: "duplicate_task",
            status: "in_progress",
            new_project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            new_task: {
              gid: "12345",
              resource_type: "task",
              name: "Bug Task",
              resource_subtype: "default_task",
              created_by: {
                gid: "1111",
                resource_type: "user",
              },
            },
            new_project_template: {
              gid: "12345",
              resource_type: "project_template",
              name: "Packing list",
            },
            new_graph_export: {
              gid: "12345",
              resource_type: "graph_export",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/domain_export/7588024658887731/download/ domain_export_2563645399633793_7588024658887731_2023018-201726.json.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Content-Sha256=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host&x-id=GetObject#_=_",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
            new_resource_export: {
              gid: "12345",
              resource_type: "export_request",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/object_export/7588024658887731/download/ object_export_2563645399633793_7588024658887731_2023018-201726.jsonl.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Credential=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_template_gid, name, task_id, insert_before, insert_after } = context.payload.data;
        //   const { project_id } = context.payload.config_fields;

        if (!task_template_gid) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        // // Normalize include: array → comma-separated string
        // let includeParam = "";
        // if (include) {
        //   if (Array.isArray(include)) {
        //     includeParam = include.join(",");
        //   } else if (typeof include === "string") {
        //     includeParam = include; // already comma-separated
        //   }
        // }

        // Asana duplicate endpoint
        const endpoint = `task_templates/${task_template_gid}/instantiateTask?opt_fields=new_graph_export,status,new_graph_export.completed_at,new_graph_export.created_at,new_graph_export.download_url,new_project,new_project.name,new_project_template,new_project_template.name,new_resource_export,new_resource_export.completed_at,new_resource_export.created_at,new_resource_export.download_url,new_task,new_task.created_by,new_task.name,new_task.resource_subtype,new_task_template,new_task_template.name,resource_subtype`;

        // Build payload exactly as Asana expects
        const payload: any = {
          data: {},
        };

        if (name) payload.data.name = name;
        if (insert_after) payload.data.insert_after = insert_after;
        if (insert_before) payload.data.insert_before = insert_before;

        // POST the request
        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Task From Template");
      }
    },
  },
  add_project_to_task: {
    id: "add_project_to_task",
    name: "Add Project to Task",
    title: "Add Project to Task",
    subtitle: "Associate an existing Asana task with a project.",
    description:
      "Adds an existing task to a project. You can optionally place it before or after another task, or inside a specific section.",
    help: "Provide the Task ID and Project ID. Optionally choose insert_before, insert_after, or a Section ID.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
      getAllProjectSection,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);

        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: true,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },

          {
            name: "section_id",
            label: "Section ID",
            type: "string",
            control_type: "select",
            dependentTo: ["project_id"],
            function: "getAllProjectSection",
            hint: "Cannot be used with insert_before or insert_after",
            optional: true,
          },

          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },

          {
            name: "insert_before",
            label: "Insert Before (Task ID)",
            hint: "Cannot be used with insert_after or section_id",
            type: "string",
            optional: true,
          },
          {
            name: "insert_after",
            label: "Insert After (Task ID)",
            hint: "Cannot be used with insert_before or section_id",
            type: "string",
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async () => [
        {
          name: "success",
          label: "Success",
          type: "string",
          control_type: "text",
        },
        {
          name: "message",
          label: "Message",
          type: "string",
          control_type: "text",
        },
      ],
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { project_id, task_id, insert_before, insert_after, section_id } = context.payload.data;

        if (!task_id || !project_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID and Project ID are required." },
          };
        }

        // Asana endpoint
        const endpoint = `tasks/${task_id}/addProject`;

        // Build payload
        const payload: any = {
          data: {
            project: project_id,
          },
        };

        if (insert_before) payload.data.insert_before = insert_before;
        if (insert_after) payload.data.insert_after = insert_after;
        if (section_id) payload.data.section = section_id;

        // Make request
        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Task successfully added to project.",
          },
        };
      } catch (error) {
        return handleActionError(error, context, "Add Project to Task");
      }
    },
  },
  remove_project_from_task: {
    id: "remove_project_from_task",
    name: "Remove Project From Task",
    title: "Remove Project From Task",
    subtitle: "Detach a task from a project.",
    description:
      "Removes an existing Asana task from a specific project. This does not delete the task — it only unlinks it from the selected project.",
    help: "Provide the Task ID and Project ID. The task will be removed from the project.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);

        return [
          {
            name: "workspace_id",
            label: "Workspace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: true,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },

          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async () => [
        {
          name: "success",
          label: "Success",
          type: "string",
          control_type: "text",
        },
        {
          name: "message",
          label: "Message",
          type: "string",
          control_type: "text",
        },
      ],
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { project_id, task_id } = context.payload.data;

        if (!task_id || !project_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID and Project ID are required." },
          };
        }

        const endpoint = `tasks/${task_id}/removeProject`;

        const payload: any = {
          data: { project: project_id },
        };

        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Task successfully removed from project.",
          },
        };
      } catch (error) {
        return handleActionError(error, context, "Remove Project From Task");
      }
    },
  },
  add_followers_to_task: {
    id: "add_followers_to_task",
    name: "Add Followers to Task",
    title: "Add Followers to Task",
    subtitle: "Add one or more followers to an Asana task.",
    description:
      "Adds selected users as followers to an existing Asana task. Followers receive updates when the task changes.",
    help: "Choose the Task ID and select users to add as followers.",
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

    sample: { fields: async () => [] },
    pick_lists: {
      getAllUsersForWorkspace,
      getAllProject,
    },
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const outputSchema = await getOutputTaskSchema2(context);

        return [...outputSchema];
      },
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const userDropdown = await getAllUsersForWorkspace(context);

        return [
          {
            name: "task_id",
            label: "Task ID",
            type: "string",
            optional: false,
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: userDropdown,
            optional: false,
          },
        ];
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_id, followers }: any = context.payload.data;

        if (!task_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        const payload = {
          data: {
            followers,
          },
        };

        const endpoint = `tasks/${task_id}/addFollowers`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) return result;

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Add Followers To Task");
      }
    },
  },
  remove_followers_from_task: {
    id: "remove_followers_from_task",
    name: "Remove Followers from Task",
    title: "Remove Followers from Task",
    subtitle: "Remove one or more followers from an Asana task.",
    description:
      "Removes selected users from the follower list of an Asana task. They will no longer receive updates about the task.",
    help: "Choose the Task ID and select users to remove as followers.",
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

    sample: { fields: async () => [] },
    pick_lists: {
      getAllUsersForWorkspace,
      getAllProject,
    },

    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const outputSchema = await getOutputTaskSchema2(context);

        return [...outputSchema];
      },
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const userDropdown = await getAllUsersForWorkspace(context);

        return [
          {
            name: "task_id",
            label: "Task ID",
            type: "string",
            optional: false,
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: userDropdown,
            optional: false,
          },
        ];
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_id, followers }: any = context.payload.data;

        if (!task_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        const payload = {
          data: {
            followers,
          },
        };

        const endpoint = `tasks/${task_id}/removeFollowers`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) return result;

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Remove Followers From Task");
      }
    },
  },

  find_user: {
    id: "find_user",
    name: "Find User",
    title: "Find User",
    subtitle: "Find a user by their User ID or Email.",
    description: "Retrieves user details from Asana using the provided user identifier.",
    help: "Enter a valid User ID or Email (for example, '123456789' or 'john@company.com') to fetch user details from Asana.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (): Promise<any> => {
        return [
          {
            name: "user",
            label: "User Email Or User GID",
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        //dataFound
        const outputSchema = await getOutputSchema(
          context,
          "users?opt_fields=name,email,resource_type,offset,path,uri,workspaces,workspaces.gid,workspaces.name,workspaces.resource_type,photo,photo.image_21x21,photo.image_27x27,photo.image_36x36,photo.image_60x60,photo.image_128x128,photo.image_1024x1024,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type",
          "No sample user found"
        );
        return [
          ...outputSchema,
          {
            name: "dataFound",
            label: "Data Found",
            type: "string",
            control_type: "text",
            optional: true,
          },
        ];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { user } = context.payload.data;
        if (!user) {
          return {
            statusCode: 400,
            data: { error: "Email or ID is required." },
          };
        }

        const endpoint = `users/${user}?opt_fields=name,email,resource_type,offset,path,uri,workspaces,workspaces.gid,workspaces.name,workspaces.resource_type,photo,photo.image_21x21,photo.image_27x27,photo.image_36x36,photo.image_60x60,photo.image_128x128,photo.image_1024x1024,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type`;
        const result = await makeAsanaRequest(context, "GET", endpoint);

        // 3️⃣ Handle explicit API-level errors
        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (error) {
        // 6️⃣ Catch unexpected/runtime errors
        return handleActionError(error, context, "Find User");
      }
    },
  },

  find_project: {
    id: "find_project",
    name: "Find Project",
    title: "Find Project",
    subtitle: "Find a project by its Project ID.",
    description: "Retrieves project details from Asana using the provided Project ID.",
    help: "Enter a valid Project ID (for example, '120987654321') to fetch project details from Asana.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (): Promise<any> => {
        return [
          {
            name: "project_id",
            label: "Project GID",
            type: "string",
            optional: false,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        //dataFound
        const outputSchema = await getOutputSchema(
          context,
          "projects?opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others",
          "No sample project found"
        );
        return [
          ...outputSchema,
          {
            name: "dataFound",
            label: "Data Found",
            type: "string",
            control_type: "text",
            optional: true,
          },
        ];
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { project_id } = context.payload.data;
        if (!project_id) {
          return {
            statusCode: 400,
            data: { error: "Project ID is required." },
          };
        }

        const endpoint = `projects/${project_id}?opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`;
        const result = await makeAsanaRequest(context, "GET", endpoint);

        // 3️⃣ Handle explicit API-level errors
        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (error) {
        // 6️⃣ Catch unexpected/runtime errors
        return handleActionError(error, context, "Find Project");
      }
    },
  },
  create_project: {
    id: "create_project",
    name: "Create Project",
    title: "Create Project",
    subtitle: "Create a new project inside Asana",
    description: "Creates a project inside a workspace or team with multiple optional configuration options.",
    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    // ----------------------------------------------------
    // ⚙️ CONFIG FIELDS
    // ----------------------------------------------------
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },

    // ----------------------------------------------------
    // 🧱 INPUT SCHEMA
    // ----------------------------------------------------
    input_schema: {
      fields: async (context: AppContext) => {
        const userDropDwon = await getAllUsersForWorkspace(context);
        const teamDropDown = await getAllTeams(context);
        //   const customFields = await getAllCustomFieldsForWorkspaceOrTeam(context);

        return [
          {
            name: "team_id",
            label: "Team",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: teamDropDown,
          },
          {
            name: "name",
            label: "Project Name",
            type: "string",
            optional: false,
          },
          {
            name: "archived",
            label: "Archived",
            control_type: "select",
            type: "boolean",
            pick_list: [
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ],
            optional: true,
          },
          {
            name: "color",
            label: "Color",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              "dark-pink",
              "dark-green",
              "dark-blue",
              "dark-red",
              "dark-teal",
              "dark-purple",
              "dark-orange",
              "dark-brown",
              "dark-warm-gray",

              "light-pink",
              "light-green",
              "light-blue",
              "light-red",
              "light-teal",
              "light-brown",
              "light-warm-gray",
              "none",
              "null",

              "light-purple",
              "light-orange",
            ].map((c) => ({ label: c, value: c })),
          },

          {
            name: "default_view",
            label: "Default View",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: ["list", "board", "calendar", "timeline"].map((v) => ({
              label: v,
              value: v,
            })),
          },
          {
            name: "due_on",
            label: "Due On",
            type: "string",
            optional: true,
            control_type: "date",
            hint: "YYYY-MM-DD",
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",
            optional: true,
            control_type: "text-area",
          },
          {
            name: "html_notes",
            label: "Html notes",
            type: "string",
            optional: true,
            control_type: "text-area",
          },
          {
            name: "privacy_setting",
            label: "Privacy Setting",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "public_to_workspace", value: "public_to_workspace" },
              { label: "private_to_team", value: "private_to_team" },
              { label: "private", value: "private" },
            ],
          },
          {
            name: "start_on",
            label: "Start Date",
            type: "string",
            optional: true,
            hint: "YYYY-MM-DD",
            control_type: "date",
          },
          {
            name: "default_access_level",
            label: "Default Access Level",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "Admin", value: "admin" },
              { label: "Editor", value: "editor" },
              { label: "Commenter", value: "commenter" },
              { label: "Viewer", value: "viewer" },
            ],
          },
          {
            name: "minimum_access_level_for_customization",
            label: "Minimum Access Level For Customization",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "Admin", value: "admin" },
              { label: "Editor", value: "editor" },
            ],
          },
          {
            name: "minimum_access_level_for_sharing",
            label: "Minimum Access Level For Sharing",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "Admin", value: "admin" },
              { label: "Editor", value: "editor" },
            ],
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          {
            name: "owner",
            label: "Owner",
            type: "string",
            control_type: "select",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          //...customFields
        ];
      },
    },

    // ----------------------------------------------------
    // 🧱 OUTPUT SCHEMA
    // (Auto-generate from Asana response)
    // ----------------------------------------------------
    output_schema: {
      fields: async (context: AppContext) => {
        const WorkSpaceID = context.payload.config_fields.workspace_id;
        const schema = await getOutputSchema(
          context,
          `projects?workspace=${WorkSpaceID}&opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`,
          "No project created"
        );
        return schema;
      },
    },

    // ----------------------------------------------------
    // 🚀 EXECUTE
    // ----------------------------------------------------
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const data = context.payload.data;
        const config = context.payload.config_fields;

        const {
          name,
          notes,
          html_notes,
          color,
          archived,
          due_on,
          start_on,
          default_view,
          privacy_setting,
          default_access_level,
          minimum_access_level_for_customization,
          minimum_access_level_for_sharing,
          current_status_update_title,
          followers,
          owner,
          team_id,
        }: any = data;

        const workspace_id = config.workspace_id;

        // ------------------------------------------------------
        // Basic validation
        // ------------------------------------------------------
        if (!name) {
          return {
            statusCode: 400,
            data: { error: "Project name is required" },
          };
        }

        if (!workspace_id) {
          return {
            statusCode: 400,
            data: { error: "Workspace ID is required" },
          };
        }

        // ------------------------------------------------------
        // Followers Handling
        // ------------------------------------------------------
        let followersList: string[] | undefined = undefined;

        if (Array.isArray(followers)) {
          followersList = followers.map(String);
        } else if (typeof followers === "string" && followers.trim() !== "") {
          followersList = followers.split(",").map((v) => v.trim());
        }

        // ------------------------------------------------------
        // Build the payload dynamically
        // Only include values actually provided
        // ------------------------------------------------------
        const payload: any = { data: {} };

        payload.data.name = name;
        if (notes) payload.data.notes = notes;
        if (html_notes) payload.data.html_notes = html_notes;
        if (color) payload.data.color = color;
        if (due_on) payload.data.due_on = due_on;
        if (start_on) payload.data.start_on = start_on;
        if (default_view) payload.data.default_view = default_view;
        if (privacy_setting) payload.data.privacy_setting = privacy_setting;

        if (default_access_level) payload.data.default_access_level = default_access_level;

        if (minimum_access_level_for_customization)
          payload.data.minimum_access_level_for_customization = minimum_access_level_for_customization;

        if (minimum_access_level_for_sharing)
          payload.data.minimum_access_level_for_sharing = minimum_access_level_for_sharing;

        // Workspace (Required by Asana)
        payload.data.workspace = workspace_id;

        // Owner
        if (owner) payload.data.owner = owner;

        // Followers
        if (followersList && followersList.length > 0) {
          payload.data.followers = followersList;
        }

        // Boolean: archived
        if (archived === "true") payload.data.archived = true;
        if (archived === "false") payload.data.archived = false;

        // Team ID (Asana expects "team", NOT "team_id")
        if (team_id) payload.data.team = team_id;

        // ------------------------------------------------------
        // Cleanup: Remove undefined fields (Asana rejects them)
        // ------------------------------------------------------
        Object.keys(payload.data).forEach((key) => {
          if (payload.data[key] === undefined) {
            delete payload.data[key];
          }
        });

        // ------------------------------------------------------
        // API Request
        // ------------------------------------------------------
        const endpoint =
          "projects?opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others";

        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Project");
      }
    },
  },
  duplicate_project: {
    id: "duplicate_project",
    name: "Duplicate Project",
    title: "Duplicate Project",
    subtitle: "Create a new project based on an existing project.",
    description: "Duplicates an existing Asana project with optional task, member, and section settings.",
    help: "Provide a valid Project ID to duplicate it.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },
    pick_lists: { getAllProject },

    input_schema: {
      fields: async () => [
        {
          name: "project_id",
          label: "Project ID",
          type: "string",
          optional: false,
        },
        {
          name: "name",
          label: "New Project Name",
          type: "string",
          optional: false,
        },
        {
          name: "team_id",
          label: "Team ID",
          type: "string",
          optional: true,
        },
        {
          name: "include",
          label: "Include Items",
          type: "array",
          control_type: "multiselect",
          pick_list: [
            { label: "Allocations", value: "allocations" },
            { label: "Forms", value: "forms" },
            { label: "Members", value: "members" },
            { label: "Notes", value: "notes" },

            { label: "Permissions", value: "permissions" },
            { label: "Task Assignee", value: "task_assignee" },
            { label: "Task Attachments", value: "task_attachments" },
            { label: "Task Dates", value: "task_dates" },

            { label: "Task Dependencies", value: "task_dependencies" },
            { label: "Task Followers", value: "task_followers" },
            { label: "Task Notes", value: "task_notes" },
            { label: "Task Projects", value: "task_projects" },

            { label: "Task Subtasks", value: "task_subtasks" },
            { label: "Task Tags", value: "task_tags" },
            { label: "Task Templates", value: "task_templates" },
            { label: "Task Type (Default)", value: "task_type_default" },
          ],
          optional: true,
        },
        {
          name: "should_skip_weekends",
          label: "should_skip_weekends",
          control_type: "select",
          pick_list: [
            { label: "True", value: "true" },
            { label: "False", value: "false" },
          ],
          type: "boolean",
          optional: true,
        },
        {
          name: "due_on",
          label: "Due On",
          hint: "YYYY-MM-DD",

          type: "string",
          optional: true,
        },
        {
          name: "start_on",
          label: "Start On",
          hint: "YYYY-MM-DD",
          type: "string",
          optional: true,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "job",
            resource_subtype: "duplicate_task",
            status: "in_progress",
            new_project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            new_task: {
              gid: "12345",
              resource_type: "task",
              name: "Bug Task",
              resource_subtype: "default_task",
              created_by: {
                gid: "1111",
                resource_type: "user",
              },
            },
            new_project_template: {
              gid: "12345",
              resource_type: "project_template",
              name: "Packing list",
            },
            new_graph_export: {
              gid: "12345",
              resource_type: "graph_export",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/domain_export/7588024658887731/download/ domain_export_2563645399633793_7588024658887731_2023018-201726.json.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Content-Sha256=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host&x-id=GetObject#_=_",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
            new_resource_export: {
              gid: "12345",
              resource_type: "export_request",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/object_export/7588024658887731/download/ object_export_2563645399633793_7588024658887731_2023018-201726.jsonl.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Credential=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { project_id, name, team_id, include, due_on, start_on, should_skip_weekends } = context.payload.data;

        // Build include array → must be an actual array (not comma separated)
        const includeArray = Array.isArray(include) ? include : undefined;

        // Build schedule_dates object (only include fields that exist)
        const schedule_dates: any = {};

        if (due_on) schedule_dates.due_on = due_on;
        if (start_on) schedule_dates.start_on = start_on;

        if (should_skip_weekends === "true") schedule_dates.should_skip_weekends = true;
        if (should_skip_weekends === "false") schedule_dates.should_skip_weekends = false;

        // If schedule_dates is empty → delete it (Asana doesn’t accept empty object)
        const hasScheduleValues = Object.keys(schedule_dates).length > 0;

        // Build final payload
        const payload: any = {
          data: {},
        };

        if (name) payload.data.name = name;
        if (team_id) payload.data.team = team_id;
        if (includeArray) payload.data.include = includeArray;
        if (hasScheduleValues) payload.data.schedule_dates = schedule_dates;

        // Correct endpoint
        const endpoint = `projects/${project_id}/duplicate`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }
        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Duplicate Project");
      }
    },
  },
  update_project: {
    id: "update_project",
    name: "Update Project",
    title: "Update Project",
    subtitle: "Modify fields of an existing project.",
    description: "Updates an Asana project's details such as name, notes, owner, privacy, or due dates.",
    help: "Provide Project ID and at least one field to update.",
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

    pick_lists: {
      getAllProject,
    },

    sample: { fields: async () => [] },

    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },
    input_schema: {
      fields: async (context: AppContext) => {
        const userDropDwon = await getAllUsersForWorkspace(context);
        const teamDropDown = await getAllTeams(context);
        //   const customFields = await getAllCustomFieldsForWorkspaceOrTeam(context);

        return [
          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            optional: false,
          },
          {
            name: "name",
            label: "Project Name",
            type: "string",
            optional: true,
          },
          {
            name: "team_id",
            label: "Team",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: teamDropDown,
          },

          {
            name: "archived",
            label: "Archived",
            type: "boolean",
            control_type: "select",
            pick_list: [
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ],
            optional: true,
          },
          {
            name: "color",
            label: "Color",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              "dark-pink",
              "dark-green",
              "dark-blue",
              "dark-red",
              "dark-teal",
              "dark-purple",
              "dark-orange",
              "dark-brown",
              "dark-warm-gray",

              "light-pink",
              "light-green",
              "light-blue",
              "light-red",
              "light-teal",
              "light-brown",
              "light-warm-gray",
              "none",
              "null",

              "light-purple",
              "light-orange",
            ].map((c) => ({ label: c, value: c })),
          },

          {
            name: "default_view",
            label: "Default View",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: ["list", "board", "calendar", "timeline"].map((v) => ({
              label: v,
              value: v,
            })),
          },
          {
            name: "due_on",
            label: "Due On",
            type: "string",
            optional: true,
            control_type: "date",
            hint: "YYYY-MM-DD",
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",
            optional: true,
            control_type: "text-area",
          },
          {
            name: "html_notes",
            label: "Html notes",
            type: "string",
            optional: true,
            control_type: "text-area",
          },
          {
            name: "privacy_setting",
            label: "Privacy Setting",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "public_to_workspace", value: "public_to_workspace" },
              { label: "private_to_team", value: "private_to_team" },
              { label: "private", value: "private" },
            ],
          },
          {
            name: "start_on",
            label: "Start Date",
            type: "string",
            optional: true,
            hint: "YYYY-MM-DD",
            control_type: "date",
          },
          {
            name: "default_access_level",
            label: "Default Access Level",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "Admin", value: "admin" },
              { label: "Editor", value: "editor" },
              { label: "Commenter", value: "commenter" },
              { label: "Viewer", value: "viewer" },
            ],
          },
          {
            name: "minimum_access_level_for_customization",
            label: "Minimum Access Level For Customization",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "Admin", value: "admin" },
              { label: "Editor", value: "editor" },
            ],
          },
          {
            name: "minimum_access_level_for_sharing",
            label: "Minimum Access Level For Sharing",
            type: "string",
            optional: true,
            control_type: "select",
            pick_list: [
              { label: "Admin", value: "admin" },
              { label: "Editor", value: "editor" },
            ],
          },

          {
            name: "owner",
            label: "Owner",
            type: "string",
            control_type: "select",
            pick_list: userDropDwon, //dropdown
            optional: true,
          },
          //...customFields
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const WorkSpaceID = context.payload.config_fields.workspace_id;
        const schema = await getOutputSchema(
          context,
          `projects?workspace=${WorkSpaceID}&opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`,
          "No project created"
        );
        return schema;
      },
    },

    execute: async (context: AppContext) => {
      try {
        const data = context.payload.data;

        const {
          project_id,
          name,
          notes,
          html_notes,
          owner,
          due_on,
          start_on,
          default_view,
          color,
          archived,
          privacy_setting,
          team_id,
          default_access_level,
          minimum_access_level_for_customization,
          minimum_access_level_for_sharing,
          followers,
        } = data;

        // Build payload dynamically - only include fields user selected
        const payload: any = { data: {} };

        if (name) payload.data.name = name;
        if (notes) payload.data.notes = notes;
        if (html_notes) payload.data.html_notes = html_notes;

        if (owner) payload.data.owner = owner;

        if (team_id) payload.data.team = team_id; // Asana expects "team", not "team_id"

        if (default_view) payload.data.default_view = default_view;
        if (color) payload.data.color = color;
        if (privacy_setting) payload.data.privacy_setting = privacy_setting;

        if (default_access_level) payload.data.default_access_level = default_access_level;

        if (minimum_access_level_for_customization)
          payload.data.minimum_access_level_for_customization = minimum_access_level_for_customization;

        if (minimum_access_level_for_sharing)
          payload.data.minimum_access_level_for_sharing = minimum_access_level_for_sharing;

        // Dates
        if (due_on) payload.data.due_on = due_on;
        if (start_on) payload.data.start_on = start_on;

        // Archived → convert string to boolean
        if (archived === "true") payload.data.archived = true;
        if (archived === "false") payload.data.archived = false;

        // Followers → expected as array of gids
        if (Array.isArray(followers) && followers.length > 0) {
          payload.data.followers = followers;
        }

        // Endpoint
        const endpoint = `projects/${project_id}?opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`;

        const result = await makeAsanaRequest(context, "PUT", endpoint, payload);
        if (result.data?.error || result.data?.errors) {
          return result;
        }
        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Update Project");
      }
    },
  },
  delete_project: {
    id: "delete_project",
    name: "Delete Project",
    title: "Delete Project",
    subtitle: "Delete an Asana project.",
    description: "Deletes the specified Asana project. This action cannot be undone.",
    help: "Provide Project ID to delete it.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => [
        {
          name: "project_id",
          label: "Project ID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async () => [
        { name: "success", label: "Success", type: "string" },
        { name: "message", label: "Message", type: "string" },
      ],
    },

    execute: async (context: AppContext) => {
      try {
        const { project_id } = context.payload.data;

        const endpoint = `projects/${project_id}`;

        const result = await makeAsanaRequest(context, "DELETE", endpoint);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }
        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Project deleted successfully",
          },
        };
      } catch (error) {
        return handleActionError(error, context, "Delete Project");
      }
    },
  },
  add_users_to_project: {
    id: "add_users_to_project",
    name: "Add Users to Project",
    title: "Add Users to Project",
    subtitle: "Assign users as project members.",
    description: "Adds users to an Asana project.",
    help: "Select Project ID and users to add.",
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

    sample: { fields: async () => [] },
    pick_lists: {
      getAllUsersForWorkspace,
    },
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const users = await getAllUsersForWorkspace(context);

        return [
          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            optional: false,
          },
          {
            name: "members",
            label: "Users",
            type: "array",
            control_type: "multiselect",
            pick_list: users,
            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const WorkSpaceID = context.payload.config_fields.workspace_id;
        const schema = await getOutputSchema(
          context,
          `projects?workspace=${WorkSpaceID}&opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`,
          "No project created"
        );
        return schema;
      },
    },
    execute: async (context: AppContext) => {
      try {
        const { project_id, members } = context.payload.data;

        if (!project_id) {
          return { statusCode: 400, data: { error: "Project ID is required" } };
        }

        // ------------------------------------------------------
        // Normalize members input into a clean string[]
        // ------------------------------------------------------
        let membersList: string[] = [];

        if (Array.isArray(members)) {
          // Case 1: ["1","2","3"]  OR  ["a,b,c"]
          members.forEach((item) => {
            if (typeof item === "string" && item.includes(",")) {
              membersList.push(
                ...item
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            } else if (item) {
              membersList.push(String(item).trim());
            }
          });
        } else if (typeof members === "string") {
          const trimmed = members.trim();

          if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            // Case 2: stringified array → '["1","2"]'
            try {
              const parsed = JSON.parse(trimmed);
              if (Array.isArray(parsed)) {
                membersList.push(...parsed.map((v: any) => String(v).trim()).filter(Boolean));
              }
            } catch (e) {
              // fallback to comma split
              membersList.push(
                ...trimmed
                  .replace(/[\[\]]/g, "")
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            }
          } else if (trimmed.includes(",")) {
            // Case 3: "r,rr,rr"
            membersList.push(
              ...trimmed
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean)
            );
          } else if (trimmed !== "") {
            // Case 4: Single string value
            membersList.push(trimmed);
          }
        }

        const payload = {
          data: {
            members: membersList,
          },
        };

        const endpoint = `projects/${project_id}/addMembers`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Add Users To Project");
      }
    },
  },
  remove_users_from_project: {
    id: "remove_users_from_project",
    name: "Remove Users From Project",
    title: "Remove Users From Project",
    subtitle: "Remove members from a project.",
    description: "Detaches one or more users from an Asana project.",
    help: "Select Project ID and users to remove.",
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

    sample: { fields: async () => [] },
    pick_lists: {
      getAllUsersForWorkspace,
    },
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },
    input_schema: {
      fields: async (context: AppContext) => {
        const users = await getAllUsersForWorkspace(context);
        return [
          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            optional: false,
          },
          {
            name: "members",
            label: "Users",
            type: "array",
            control_type: "multiselect",
            pick_list: users,
            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const WorkSpaceID = context.payload.config_fields.workspace_id;
        const schema = await getOutputSchema(
          context,
          `projects?workspace=${WorkSpaceID}&opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`,
          "No project created"
        );
        return schema;
      },
    },
    execute: async (context: AppContext) => {
      try {
        const { project_id, members } = context.payload.data;

        if (!project_id) {
          return { statusCode: 400, data: { error: "Project ID is required" } };
        }

        // ------------------------------------------------------
        // Normalize members input into a clean string[]
        // ------------------------------------------------------
        let membersList: string[] = [];

        if (Array.isArray(members)) {
          // Case 1: ["1","2","3"] or ["a,b,c"]
          members.forEach((item) => {
            if (typeof item === "string" && item.includes(",")) {
              membersList.push(
                ...item
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            } else if (item) {
              membersList.push(String(item).trim());
            }
          });
        } else if (typeof members === "string") {
          const trimmed = members.trim();

          if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            // Case 2: stringified array '["1","2"]'
            try {
              const parsed = JSON.parse(trimmed);
              if (Array.isArray(parsed)) {
                membersList.push(...parsed.map((v: any) => String(v).trim()).filter(Boolean));
              }
            } catch (_) {
              // fallback to comma split
              membersList.push(
                ...trimmed
                  .replace(/[\[\]]/g, "")
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            }
          } else if (trimmed.includes(",")) {
            // Case 3: "1,2,3"
            membersList.push(
              ...trimmed
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean)
            );
          } else if (trimmed !== "") {
            // Case 4: single string value
            membersList.push(trimmed);
          }
        }

        // ------------------------------------------------------
        // Final payload
        // ------------------------------------------------------
        const payload = {
          data: {
            members: membersList,
          },
        };

        // ------------------------------------------------------
        // API Call
        // ------------------------------------------------------
        const endpoint = `projects/${project_id}/removeMembers`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Remove Users From Project");
      }
    },
  },
  add_followers_to_project: {
    id: "add_followers_to_project",
    name: "Add Followers to Project",
    title: "Add Followers to Project",
    subtitle: "Follow a project.",
    description: "Adds followers to a specific Asana project.",
    help: "Choose Project ID and follower list.",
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

    sample: { fields: async () => [] },

    pick_lists: {
      getAllUsersForWorkspace,
    },
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },
    input_schema: {
      fields: async (context: AppContext) => {
        const users = await getAllUsersForWorkspace(context);
        return [
          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            optional: false,
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: users,
            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const WorkSpaceID = context.payload.config_fields.workspace_id;
        const schema = await getOutputSchema(
          context,
          `projects?workspace=${WorkSpaceID}&opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`,
          "No project created"
        );
        return schema;
      },
    },
    execute: async (context: AppContext) => {
      try {
        const { project_id, followers } = context.payload.data;

        if (!project_id) {
          return { statusCode: 400, data: { error: "Project ID is required" } };
        }

        // ------------------------------------------------------
        // Normalize followers input into clean string[]
        // ------------------------------------------------------
        let followersList: string[] = [];

        if (Array.isArray(followers)) {
          // Case 1: ["1","2","3"] or ["a,b,c"]
          followers.forEach((item) => {
            if (typeof item === "string" && item.includes(",")) {
              followersList.push(
                ...item
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            } else if (item) {
              followersList.push(String(item).trim());
            }
          });
        } else if (typeof followers === "string") {
          const trimmed = followers.trim();

          if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            // Case 2: stringified array: '["1","2"]'
            try {
              const parsed = JSON.parse(trimmed);
              if (Array.isArray(parsed)) {
                followersList.push(...parsed.map((v: any) => String(v).trim()).filter(Boolean));
              }
            } catch (_) {
              // fallback: remove brackets → split by comma
              followersList.push(
                ...trimmed
                  .replace(/[\[\]]/g, "")
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            }
          } else if (trimmed.includes(",")) {
            // Case 3: "1,2,3"
            followersList.push(
              ...trimmed
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean)
            );
          } else if (trimmed !== "") {
            // Case 4: single follower value
            followersList.push(trimmed);
          }
        }

        // ------------------------------------------------------
        // Final Payload
        // ------------------------------------------------------
        const payload = {
          data: {
            followers: followersList,
          },
        };

        // ------------------------------------------------------
        // API Call
        // ------------------------------------------------------
        const endpoint = `projects/${project_id}/addFollowers`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Add Followers To Project");
      }
    },
  },
  remove_followers_from_project: {
    id: "remove_followers_from_project",
    name: "Remove Followers From Project",
    title: "Remove Followers From Project",
    subtitle: "Unfollow a project.",
    description: "Removes followers from an Asana project.",
    help: "Choose Project ID and followers to remove.",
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

    sample: { fields: async () => [] },
    pick_lists: {
      getAllUsersForWorkspace,
    },
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const users = await getAllUsersForWorkspace(context);
        return [
          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            optional: false,
          },
          {
            name: "followers",
            label: "Followers",
            type: "array",
            control_type: "multiselect",
            pick_list: users,
            optional: false,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext) => {
        const WorkSpaceID = context.payload.config_fields.workspace_id;
        const schema = await getOutputSchema(
          context,
          `projects?workspace=${WorkSpaceID}&opt_fields=name,created_at,created_from_template,created_from_template.name,completed,completed_at,completed_by,completed_by.name,workspace,workspace.name,default_access_level,offset,owner,owner.name,path,permalink_url,privacy_setting,project_brief,public,start_on,team,team.name,uri,default_view,due_date,due_on,followers,followers.name,html_notes,icon,notes,modified_at,archived,color,current_status,current_status.author,current_status.author.name,current_status.color,current_status.created_at,current_status.created_by,current_status.created_by.name,current_status.html_text,current_status.modified_at,current_status.text,current_status.title,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,custom_fields,custom_fields.date_value,custom_fields.date_value.date,custom_fields.date_value.date_time,custom_fields.display_value,custom_fields.enabled,custom_fields.enum_options,custom_fields.enum_options.color,custom_fields.enum_options.enabled,custom_fields.enum_options.name,custom_fields.enum_value,custom_fields.enum_value.color,custom_fields.enum_value.enabled,custom_fields.enum_value.name,custom_fields.id_prefix,custom_fields.input_restrictions,custom_fields.is_formula_field,custom_fields.multi_enum_values,custom_fields.multi_enum_values.color,custom_fields.multi_enum_values.enabled,custom_fields.multi_enum_values.name,custom_fields.name,custom_fields.number_value,custom_fields.representation_type,custom_fields.resource_subtype,custom_fields.text_value,custom_fields.type,minimum_access_level_for_customization,minimum_access_level_for_sharing,others`,
          "No project created"
        );
        return schema;
      },
    },
    execute: async (context: AppContext) => {
      try {
        const { project_id, followers } = context.payload.data;

        if (!project_id) {
          return {
            statusCode: 400,
            data: { error: "Project ID is required" },
          };
        }

        // ------------------------------------------------------
        // Normalize followers into a clean string[]
        // ------------------------------------------------------
        let followersList: string[] = [];

        if (Array.isArray(followers)) {
          // Case 1: ["1","2","3"] OR ["a,b,c"]
          followers.forEach((item) => {
            if (typeof item === "string" && item.includes(",")) {
              followersList.push(
                ...item
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            } else if (item) {
              followersList.push(String(item).trim());
            }
          });
        } else if (typeof followers === "string") {
          const trimmed = followers.trim();

          if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            // Case 2: stringified array: '["1","2"]'
            try {
              const parsed = JSON.parse(trimmed);
              if (Array.isArray(parsed)) {
                followersList.push(...parsed.map((v: any) => String(v).trim()).filter(Boolean));
              }
            } catch (_) {
              // fallback: treat as comma-separated string
              followersList.push(
                ...trimmed
                  .replace(/[\[\]]/g, "")
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              );
            }
          } else if (trimmed.includes(",")) {
            // Case 3: "1,2,3"
            followersList.push(
              ...trimmed
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean)
            );
          } else if (trimmed !== "") {
            // Case 4: single follower ID
            followersList.push(trimmed);
          }
        }

        // ------------------------------------------------------
        // Final payload
        // ------------------------------------------------------
        const payload = {
          data: {
            followers: followersList,
          },
        };

        // ------------------------------------------------------
        // API call
        // ------------------------------------------------------
        const endpoint = `projects/${project_id}/removeFollowers`;

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result.data?.error || result.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Remove Followers From Project");
      }
    },
  },
  create_project_from_template: {
    id: "create_project_from_template",
    name: "Create Project From Template",
    title: "Create Project From Template",
    subtitle: "Create a new project using an existing project template.",
    description: "Creates a new Asana project based on a selected project template.",
    help: "Select a project template and a workspace. Optionally provide a project name and team.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    retry_on_response: [500, 502, 503, 504],
    max_retries: 3,
    cursor_enabled: false,

    pick_lists: {
      getAllProjectTemplates,
      getAllWorkspaces,
      getAllTeams,
    },

    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: true,
          },
          {
            name: "team_id",
            label: "Team ID",
            type: "string",
            control_type: "select",

            dependentTo: ["workspace_id"],
            function: "getAllTeams",
            optional: true,
          },
          {
            name: "project_template_id",
            label: "Project Tempalte ID",
            type: "string",
            control_type: "select",

            dependentTo: ["team_id"],
            function: "getAllProjectTemplates", //by team id
            optional: false,
          },
        ];
      },
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const { project_template_id }: any = context.payload.config_fields;

        let dynamicFields: any[] = [];

        // Fetch template details
        let template: any = null;

        if (project_template_id) {
          template = await getProjectTemplateById(context);
        }

        const requestedDates = template?.requested_dates || [];
        const requestedRoles = template?.requested_roles || [];

        if (requestedDates.length > 0) {
          requestedDates.forEach((item: any) => {
            dynamicFields.push({
              name: `requested_dates.${item.gid}`,
              label: item.name || "Requested Date",
              type: "string",
              optional: true,
            });
          });
        }

        if (requestedRoles.length > 0) {
          // Get workspace users for dropdown
          // const usersDropDown = await getAllUsersForWorkspace(context);

          requestedRoles.forEach((item: any) => {
            dynamicFields.push({
              name: `requested_roles.${item.gid}`,
              label: item.name || "Assign Role",
              type: "string",
            });
          });
        }

        const baseFields = [
          {
            name: "name",
            label: "New Project Name",
            type: "string",
            optional: false,
          },
          {
            name: "privacy_setting",
            label: "Privacy Setting",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "public_to_workspace", value: "public_to_workspace" },
              { label: "private_to_team", value: "private_to_team" },
              { label: "private", value: "private" },
            ],
            optional: true,
          },
          {
            name: "is_strict",
            label: "Is Strict",
            type: "boolean",
            control_type: "select",
            pick_list: [
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ],
            optional: true,
          },
        ];

        return [...baseFields, ...dynamicFields];
      },
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "job",
            resource_subtype: "duplicate_task",
            status: "in_progress",
            new_project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            new_task: {
              gid: "12345",
              resource_type: "task",
              name: "Bug Task",
              resource_subtype: "default_task",
              created_by: {
                gid: "1111",
                resource_type: "user",
              },
            },
            new_project_template: {
              gid: "12345",
              resource_type: "project_template",
              name: "Packing list",
            },
            new_graph_export: {
              gid: "12345",
              resource_type: "graph_export",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/domain_export/7588024658887731/download/ domain_export_2563645399633793_7588024658887731_2023018-201726.json.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Content-Sha256=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host&x-id=GetObject#_=_",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
            new_resource_export: {
              gid: "12345",
              resource_type: "export_request",
              created_at: "2012-02-22T02:06:58.147Z",
              download_url:
                "https://asana-export-us-east-1.s3.us-east-1.amazonaws.com/2563645399633793/object_export/7588024658887731/download/ object_export_2563645399633793_7588024658887731_2023018-201726.jsonl.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256& X-Amz-Credential=xxxxxxxx&X-Amz-Date=xxxxxxxx&X-Amz-Expires=300&X-Amz-Security-Token=xxxxxxxx& X-Amz-Signature=xxxxxxxx&X-Amz-SignedHeaders=host",
              completed_at: "2012-02-22T03:06:58.147Z",
            },
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const data = context.payload.data;
        const config = context.payload.config_fields;

        const { name, privacy_setting, is_strict }: any = data;

        const project_template_id = config.project_template_id;
        const workspace_id = config.workspace_id;
        const team_id: any = config.team_id;

        if (!project_template_id) {
          return {
            statusCode: 400,
            data: { error: "Project Template ID is required." },
          };
        }

        if (!workspace_id) {
          return {
            statusCode: 400,
            data: { error: "Workspace ID is required." },
          };
        }

        // ----------------------------------------------------
        // 1. Parse requested_dates and requested_roles
        // ----------------------------------------------------
        const finalRequestedDates: any[] = [];
        const finalRequestedRoles: any[] = [];

        Object.keys(data).forEach((key) => {
          // ---- Requested Dates ----
          // key example: requested_dates.1 → gid = "1"
          if (key.startsWith("requested_dates.")) {
            const gid = key.split(".")[1];
            const dateValue = data[key];

            if (gid && dateValue) {
              finalRequestedDates.push({
                gid,
                value: dateValue, // REQUIRED FORMAT
              });
            }
          }

          // ---- Requested Roles ----
          // key example: requested_roles.5 → gid = "5"
          if (key.startsWith("requested_roles.")) {
            const gid = key.split(".")[1];
            const member = data[key];

            if (gid && member) {
              finalRequestedRoles.push({
                gid,
                value: member, // REQUIRED FORMAT
              });
            }
          }
        });

        // ----------------------------------------------------
        // 2. Build Asana payload
        // ----------------------------------------------------
        const payload: any = {
          data: {
            workspace: workspace_id,
          },
        };

        if (name && name.trim() !== "") payload.data.name = name.trim();
        if (team_id && String(team_id).trim() !== "") payload.data.team = team_id;

        if (privacy_setting) payload.data.privacy_setting = privacy_setting;

        if (is_strict === "true") payload.data.is_strict = true;
        if (is_strict === "false") payload.data.is_strict = false;

        if (finalRequestedDates.length > 0) {
          payload.data.requested_dates = finalRequestedDates;
        }

        if (finalRequestedRoles.length > 0) {
          payload.data.requested_roles = finalRequestedRoles;
        }

        // Clean undefined
        Object.keys(payload.data).forEach((k) => {
          if (payload.data[k] === undefined || payload.data[k] === "" || payload.data[k] === null) {
            delete payload.data[k];
          }
        });

        // ----------------------------------------------------
        // 3. Asana endpoint
        // ----------------------------------------------------
        const endpoint =
          `project_templates/${project_template_id}/instantiateProject` +
          `?opt_fields=` +
          ["new_project", "new_project.gid", "new_project.name", "new_project.resource_type", "status"].join(",");

        // ----------------------------------------------------
        // 4. Make Asana API request
        // ----------------------------------------------------

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Project From Template");
      }
    },
  },

  create_tag: {
    id: "create_tag",
    name: "Create Tag",
    title: "Create Tag",
    subtitle: "Create a new tag in an Asana workspace.",
    description: "Creates a new tag inside an Asana workspace.",
    help: "Select a workspace and provide a name for the new tag. Optionally specify a color and notes.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllWorkspaces,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);

        const colorOptions = [
          "dark-pink",
          "dark-green",
          "dark-blue",
          "dark-red",
          "dark-teal",
          "dark-brown",
          "dark-orange",
          "dark-purple",
          "dark-warm-gray",
          "light-pink",
          "light-green",
          "light-blue",
          "light-red",
          "light-teal",
          "light-brown",
          "light-orange",
          "light-purple",
          "light-warm-gray",
        ].map((c) => ({ label: c, value: c }));
        //          const userDropdown = await getAllUsersGlobally(context);

        return [
          {
            name: "workspace_id",
            label: "Workspace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: true,
          },
          {
            name: "name",
            label: "Tag Name",
            type: "string",
            optional: false,
          },
          {
            name: "color",
            label: "Color",
            type: "string",
            control_type: "select",
            pick_list: colorOptions,
            optional: true,
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",
            optional: true,
          },
          {
            name: "followers",
            label: "Followers(User GID or User Email)",
            type: "string",
            hint: "Enter ID or Email by comma separated eg:122,test@gmail.com,3",

            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const sampleData = {
          gid: "12345",
          resource_type: "tag",
          name: "Stuff to buy",
          color: "light-green",
          notes: "Mittens really likes the stuff from Humboldt.",
          created_at: "2012-02-22T02:06:58.147Z",
          followers: [
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
          ],
          workspace: {
            gid: "12345",
            resource_type: "workspace",
            name: "My Company Workspace",
          },
          permalink_url: "https://app.asana.com/0/resource/123456789/list",
        };

        // 4️⃣ Generate flat schema
        const schema = flattenAndGenerateSchema(sampleData);

        // 5️⃣ Return generated schema
        return schema;
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { workspace_id, name, color, notes, followers } = context.payload.data;

        const endpoint = `tags`;

        // --- Normalize followers into an array ---
        let normalizedFollowers: string[] | undefined;

        if (followers) {
          if (Array.isArray(followers)) {
            normalizedFollowers = followers;
          } else if (typeof followers === "string") {
            if (followers.includes(",")) {
              normalizedFollowers = followers
                .split(",")
                .map((f) => f.trim())
                .filter(Boolean);
            } else if (followers.startsWith("[") && followers.endsWith("]")) {
              try {
                normalizedFollowers = JSON.parse(followers);
              } catch {
                return {
                  statusCode: 400,
                  data: { error: "Invalid followers JSON array." },
                };
              }
            } else {
              normalizedFollowers = [followers];
            }
          }
        }

        const payload: any = {
          data: { name },
        };

        if (workspace_id) payload.data.workspace = workspace_id;
        if (color) payload.data.color = color;
        if (notes) payload.data.notes = notes;
        if (normalizedFollowers?.length) payload.data.followers = normalizedFollowers;

        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) return result;

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Tag");
      }
    },
  },
  get_tag: {
    id: "get_tag",
    name: "Get Tag",
    title: "Get Tag",
    subtitle: "Retrieve a tag by its GID.",
    description: "Fetches details of a specific tag using its Tag GID.",
    help: "Provide the Tag GID to retrieve its details.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "tag_gid",
          label: "Tag GID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const sampleData = {
          gid: "12345",
          resource_type: "tag",
          name: "Stuff to buy",
          color: "light-green",
          notes: "Mittens really likes the stuff from Humboldt.",
          created_at: "2012-02-22T02:06:58.147Z",
          followers: [
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
          ],
          workspace: {
            gid: "12345",
            resource_type: "workspace",
            name: "My Company Workspace",
          },
          dataFound: "false",
          permalink_url: "https://app.asana.com/0/resource/123456789/list",
        };

        // 4️⃣ Generate flat schema
        const schema = flattenAndGenerateSchema(sampleData);

        // 5️⃣ Return generated schema
        return schema;
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { tag_gid } = context.payload.data;

        if (!tag_gid) {
          return { statusCode: 400, data: { error: "Tag GID is required." } };
        }

        const endpoint = `tags/${tag_gid}`;

        const result: any = await makeAsanaRequest(context, "GET", endpoint);

        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (error) {
        return handleActionError(error, context, "Get Tag");
      }
    },
  },
  update_tag: {
    id: "update_tag",
    name: "Update Tag",
    title: "Update Tag",
    subtitle: "Modify fields of an existing Asana tag.",
    description: "Updates the name, color, or notes of an existing tag.",
    help: "Provide the Tag GID. Optionally update name, color, or notes.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => {
        const colorOptions = [
          "dark-pink",
          "dark-green",
          "dark-blue",
          "dark-red",
          "dark-teal",
          "dark-brown",
          "dark-orange",
          "dark-purple",
          "dark-warm-gray",
          "light-pink",
          "light-green",
          "light-blue",
          "light-red",
          "light-teal",
          "light-brown",
          "light-orange",
          "light-purple",
          "light-warm-gray",
        ].map((c) => ({ label: c, value: c }));

        return [
          {
            name: "tag_gid",
            label: "Tag GID",
            type: "string",
            optional: false,
          },
          {
            name: "name",
            label: "Name",
            type: "string",
            optional: true,
          },
          {
            name: "color",
            label: "Color",
            type: "string",
            control_type: "select",
            pick_list: colorOptions,
            optional: true,
          },
          {
            name: "notes",
            label: "Notes",
            type: "string",
            optional: true,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const sampleData = {
          gid: "12345",
          resource_type: "tag",
          name: "Stuff to buy",
          color: "light-green",
          notes: "Mittens really likes the stuff from Humboldt.",
          created_at: "2012-02-22T02:06:58.147Z",
          followers: [
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
          ],
          workspace: {
            gid: "12345",
            resource_type: "workspace",
            name: "My Company Workspace",
          },
          permalink_url: "https://app.asana.com/0/resource/123456789/list",
        };

        // 4️⃣ Generate flat schema
        const schema = flattenAndGenerateSchema(sampleData);

        // 5️⃣ Return generated schema
        return schema;
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { tag_gid, name, color, notes } = context.payload.data;

        if (!tag_gid) {
          return { statusCode: 400, data: { error: "Tag GID is required." } };
        }

        const payload: any = { data: {} };
        if (name) payload.data.name = name;
        if (color) payload.data.color = color;
        if (notes) payload.data.notes = notes;

        const endpoint = `tags/${tag_gid}`;

        const result: any = await makeAsanaRequest(context, "PUT", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) return result;

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Update Tag");
      }
    },
  },
  delete_tag: {
    id: "delete_tag",
    name: "Delete Tag",
    title: "Delete Tag",
    subtitle: "Delete a tag permanently.",
    description: "Deletes an Asana tag. This action cannot be undone.",
    help: "Provide the Tag GID to delete it.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => [
        {
          name: "tag_gid",
          label: "Tag GID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async () => [
        { name: "success", type: "string", label: "Success" },
        { name: "message", type: "string", label: "Message" },
      ],
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { tag_gid } = context.payload.data;

        if (!tag_gid) {
          return { statusCode: 400, data: { error: "Tag GID is required." } };
        }

        const endpoint = `tags/${tag_gid}`;

        const result: any = await makeAsanaRequest(context, "DELETE", endpoint);
        if (result?.data?.error || result?.data?.errors) return result;

        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Tag deleted successfully.",
          },
        };
      } catch (error) {
        return handleActionError(error, context, "Delete Tag");
      }
    },
  },

  create_project_brief: {
    id: "create_project_brief",
    name: "Create Project Brief",
    title: "Create Project Brief",
    subtitle: "Create a new project brief inside a project.",
    description: "Creates a brief for a given project, including title and HTML content.",
    help: "Select a Project and provide a title and HTML body to create a project brief.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    sample: { fields: async () => [] },
    config_fields: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "project_id",
          label: "Project",
          type: "string",

          optional: false,
        },

        {
          name: "title",
          label: "Brief Title",
          type: "string",
          optional: true,
        },

        {
          name: "html_text",
          label: "HTML Content",
          type: "string",
          control_type: "text-area",
          optional: true,
        },
      ],
    },
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const sampleData = {
          gid: "12345",
          resource_type: "project_brief",
          title: "Stuff to buy — Project Brief",
          html_text: "<body>This is a <strong>project brief</strong>.</body>",
          text: "This is a project brief.",
          permalink_url: "https://app.asana.com/0/11111111/22222222",
          project: {
            gid: "12345",
            resource_type: "project",
            name: "Stuff to buy",
          },
        };

        // 4️⃣ Generate flat schema
        const schema = flattenAndGenerateSchema(sampleData);

        // 5️⃣ Return generated schema
        return schema;
      },
    },

    execute: async (context: AppContext): Promise<any> => {
      try {
        const { project_id } = context.payload.data;
        const { title, html_text } = context.payload.data;

        if (!project_id) {
          return {
            statusCode: 400,
            data: { error: "Project ID is required." },
          };
        }

        const endpoint = `projects/${project_id}/project_briefs`;

        // Build payload with only provided fields
        const payload: any = {
          data: {},
        };

        if (title) payload.data.title = title;
        if (html_text) payload.data.html_text = html_text;
        const result = await makeAsanaRequest(context, "POST", endpoint, payload);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Create Project Brief");
      }
    },
  },
  get_project_brief: {
    id: "get_project_brief",
    name: "Get Project Brief",
    title: "Get Project Brief",
    subtitle: "Retrieve details of a specific project brief.",
    description: "Fetches a project brief using its Brief ID.",
    help: "Provide the Project Brief ID.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "brief_id",
          label: "Project Brief ID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const sampleData = {
          gid: "12345",
          resource_type: "project_brief",
          title: "Stuff to buy — Project Brief",
          html_text: "<body>This is a <strong>project brief</strong>.</body>",
          text: "This is a project brief.",
          permalink_url: "https://app.asana.com/0/11111111/22222222",
          dataFound: "false",
          project: {
            gid: "12345",
            resource_type: "project",
            name: "Stuff to buy",
          },
        };

        // 4️⃣ Generate flat schema
        const schema = flattenAndGenerateSchema(sampleData);

        // 5️⃣ Return generated schema
        return schema;
      },
    },

    execute: async (context: AppContext): Promise<any> => {
      try {
        const { brief_id } = context.payload.data;

        const endpoint = `project_briefs/${brief_id}`;
        const result = await makeAsanaRequest(context, "GET", endpoint);

        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Get Project Brief");
      }
    },
  },
  update_project_brief: {
    id: "update_project_brief",
    name: "Update Project Brief",
    title: "Update Project Brief",
    subtitle: "Modify title or content of a project brief.",
    description: "Updates fields such as title and html_text of an existing project brief.",
    help: "Provide the Brief ID and the fields you want to update.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => [
        {
          name: "brief_id",
          label: "Project Brief ID",
          type: "string",
          optional: false,
        },
        {
          name: "title",
          label: "Brief Title",
          type: "string",
          optional: true,
        },
        {
          name: "text",
          label: "Text",
          type: "string",
          control_type: "text-area",
          optional: true,
        },
        {
          name: "html_text",
          label: "HTML Content",
          type: "string",
          control_type: "text-area",
          optional: true,
        },
      ],
    },
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const sampleData = {
          gid: "12345",
          resource_type: "project_brief",
          title: "Stuff to buy — Project Brief",
          html_text: "<body>This is a <strong>project brief</strong>.</body>",
          text: "This is a project brief.",
          permalink_url: "https://app.asana.com/0/11111111/22222222",
          project: {
            gid: "12345",
            resource_type: "project",
            name: "Stuff to buy",
          },
        };

        // 4️⃣ Generate flat schema
        const schema = flattenAndGenerateSchema(sampleData);

        // 5️⃣ Return generated schema
        return schema;
      },
    },

    execute: async (context: AppContext): Promise<any> => {
      try {
        const { brief_id, title, html_text, text } = context.payload.data;

        const payload: any = {
          data: {},
        };

        if (title) payload.data.title = title;
        if (html_text) payload.data.html_text = html_text;
        if (text) payload.data.text = text;

        const result = await makeAsanaRequest(context, "PUT", `project_briefs/${brief_id}`, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Update Project Brief");
      }
    },
  },
  delete_project_brief: {
    id: "delete_project_brief",
    name: "Delete Project Brief",
    title: "Delete Project Brief",
    subtitle: "Delete an existing project brief.",
    description: "Deletes a project brief permanently.",
    help: "Provide the Brief ID to delete the project brief.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => [
        {
          name: "brief_id",
          label: "Project Brief ID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async () => [
        { name: "success", type: "string" },
        { name: "message", type: "string" },
      ],
    },

    execute: async (context: AppContext): Promise<any> => {
      try {
        const { brief_id } = context.payload.data;

        const result = await makeAsanaRequest(context, "DELETE", `project_briefs/${brief_id}`);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Project Brief deleted successfully.",
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Delete Project Brief");
      }
    },
  },

  create_section_in_project: {
    id: "create_section_in_project",
    name: "Create Section in Project",
    title: "Create Section in Project",
    subtitle: "Add a new section to an Asana project.",
    description: "Creates a new section in the specified Asana project using the provided Project ID and Section Name.",
    help: "Enter a valid Project ID and a Section Name to create a new section inside an Asana project.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    pick_lists: {
      getAllProject,
      getAllProjectSection,
    },
    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        //   const dropdown = await getAllProjectSection(context);
        const WorkspaceDropDown = await getAllWorkspaces(context);
        //  console.log("Option===>", WorkspaceDropDown);

        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: true,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",

            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
          {
            name: "name",
            label: "Name",
            type: "string",
            optional: false,
          },
          {
            name: "insert_before",
            label: "Insert Before",
            type: "string",
            hint: "cannot use with the insert_after",
            control_type: "select",
            dependentTo: ["project_id"],
            function: "getAllProjectSection",

            optional: true,
          },
          {
            name: "insert_after",
            label: "Insert After",
            hint: "cannot use with the insert_before",

            type: "string",
            control_type: "select",
            dependentTo: ["project_id"],
            function: "getAllProjectSection",
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "section",
            name: "Next Actions",
            created_at: "2012-02-22T02:06:58.147Z",
            project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            projects: [
              {
                gid: "12345",
                resource_type: "project",
                name: "Stuff to buy",
              },
            ],
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { name, insert_before, insert_after } = context.payload.data;
        const { project_id } = context.payload.data;

        if (!project_id) {
          return {
            statusCode: 400,
            data: { error: "Project ID is required." },
          };
        }

        const endpoint = `projects/${project_id}/sections?opt_fields=created_at,project,name,project.name,projects,projects.name`;

        // Build payload exactly as Asana expects
        const payload: any = {
          data: {},
        };

        if (name) payload.data.name = name;
        if (insert_after) payload.data.insert_after = insert_after;
        if (insert_before) payload.data.insert_before = insert_before;

        // POST the request
        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Create Section in Project");
      }
    },
  },
  get_section: {
    id: "get_section",
    name: "Get Section",
    title: "Get Section",
    subtitle: "Retrieve details of an Asana section.",
    description: "Fetches a section using its Section ID.",
    help: "Provide a Section ID to retrieve its details.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "section_gid",
          label: "Section ID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "section",
            name: "Next Actions",
            created_at: "2012-02-22T02:06:58.147Z",
            dataFound: "false",
            project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            projects: [
              {
                gid: "12345",
                resource_type: "project",
                name: "Stuff to buy",
              },
            ],
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { section_gid } = context.payload.data;

        const endpoint = `sections/${section_gid}?opt_fields=gid,name,created_at,project,project.name`;

        const result = await makeAsanaRequest(context, "GET", endpoint);
        // 3️⃣ Handle explicit API-level errors
        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Get Section");
      }
    },
  },
  update_section: {
    id: "update_section",
    name: "Update Section",
    title: "Update Section",
    subtitle: "Rename a section in a project.",
    description: "Updates a section’s name using its Section ID.",
    help: "Provide the Section ID and a new name.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "section_gid",
          label: "Section ID",
          type: "string",
          optional: false,
        },
        {
          name: "name",
          label: "New Section Name",
          type: "string",
          optional: false,
        },
        {
          name: "insert_before",
          label: "Insert Before",
          type: "string",
          optional: true,
        },
        {
          name: "insert_after",
          label: "Insert After",
          type: "string",
          optional: true,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "section",
            name: "Next Actions",
            created_at: "2012-02-22T02:06:58.147Z",
            project: {
              gid: "12345",
              resource_type: "project",
              name: "Stuff to buy",
            },
            projects: [
              {
                gid: "12345",
                resource_type: "project",
                name: "Stuff to buy",
              },
            ],
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { section_gid, name, insert_after, insert_before } = context.payload.data;

        const endpoint = `sections/${section_gid}?opt_fields=created_at,name,project,project.name,projects,projects.name`;

        const payload: any = {
          data: {},
        };

        if (name) payload.data.name = name;
        if (insert_after) payload.data.insert_after = insert_after;
        if (insert_before) payload.data.insert_before = insert_before;

        const result = await makeAsanaRequest(context, "PUT", endpoint, payload);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Update Section");
      }
    },
  },
  delete_section: {
    id: "delete_section",
    name: "Delete Section",
    title: "Delete Section",
    subtitle: "Remove a section from a project.",
    description: "Deletes a section permanently.",
    help: "Provide a Section ID to delete it.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: { fields: async () => [] },

    sample: { fields: async () => [] },

    input_schema: {
      fields: async () => [
        {
          name: "section_gid",
          label: "Section ID",
          type: "string",
          optional: false,
          hint: "must be a empty section",
        },
      ],
    },

    output_schema: {
      fields: async () => [
        { name: "success", type: "string" },
        { name: "message", type: "string" },
      ],
    },

    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { section_gid } = context.payload.data;

        const endpoint = `sections/${section_gid}`;

        const result = await makeAsanaRequest(context, "DELETE", endpoint);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }
        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Section deleted successfully",
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Delete Section");
      }
    },
  },

  create_story: {
    id: "create_story",
    name: "Create Story",
    title: "Create Story",
    subtitle: "Add a story/comment to a task by its Task ID.",
    description: "Creates a story on an Asana task using the provided Task ID.",
    help: "Enter a valid Task ID (for example, '120987654321') to add a story to the task in Asana.",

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
    config_fields: {
      fields: async () => {
        return [
          {
            name: "sample_task_id",
            label: "Sample Task ID (must contain a story to fetch the schema)",
            type: "string",
            optional: false,
          },
        ];
      },
    },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (): Promise<any> => {
        const options = [
          { label: "Green Checkmark", value: "green_checkmark" },
          { label: "People Dancing", value: "people_dancing" },
          { label: "Dancing Unicorn", value: "dancing_unicorn" },
          { label: "Heart", value: "heart" },
          { label: "Party Popper", value: "party_popper" },
          { label: "People Waving Flags", value: "people_waving_flags" },
          { label: "Splashing Narwhal", value: "splashing_narwhal" },
          { label: "Trophy", value: "trophy" },
          { label: "Yeti Riding Unicorn", value: "yeti_riding_unicorn" },
          { label: "Celebrating People", value: "celebrating_people" },
          { label: "Determined Climbers", value: "determined_climbers" },
          { label: "Phoenix Spreading Love", value: "phoenix_spreading_love" },
        ];

        return [
          {
            name: "task_id",
            label: "Task GID",
            type: "string",
            optional: false,
          },
          {
            name: "text",
            label: "Text",
            type: "string",
            hint: "cannot use with the html_text",
            optional: true,
          },
          {
            name: "html_text",
            label: "Html Text",
            type: "string",
            hint: "cannot use with the text",
            optional: true,
          },
          {
            name: "is_pinned",
            label: "Is pinned",
            type: "boolean",
            control_type: "select",
            pick_list: [
              { label: "True", value: "true" },
              {
                label: "False",
                value: "false",
              },
            ],
            optional: true,
          },

          {
            name: "sticker_name",
            label: "Sticker Name",
            type: "string",
            control_type: "select",
            pick_list: options,
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const taskID = context.payload.config_fields.sample_task_id;
          const endpoint = `tasks/${taskID}/stories?opt_fields=assignee,assignee.name,created_at,created_by,created_by.name,custom_field,custom_field.date_value,custom_field.date_value.date,custom_field.date_value.date_time,custom_field.display_value,custom_field.enabled,custom_field.enum_options,custom_field.enum_options.color,custom_field.enum_options.enabled,custom_field.enum_options.name,custom_field.enum_value,custom_field.enum_value.color,custom_field.enum_value.enabled,custom_field.enum_value.name,custom_field.id_prefix,custom_field.input_restrictions,custom_field.is_formula_field,custom_field.multi_enum_values,custom_field.multi_enum_values.color,custom_field.multi_enum_values.enabled,custom_field.multi_enum_values.name,custom_field.name,custom_field.number_value,custom_field.representation_type,custom_field.text_value,custom_field.type,dependency,dependency.created_by,dependency.name,dependency.resource_subtype,duplicate_of,duplicate_of.created_by,duplicate_of.name,duplicate_of.resource_subtype,duplicated_from,duplicated_from.created_by,duplicated_from.name,duplicated_from.resource_subtype,follower,follower.name,hearted,hearts,hearts.user,hearts.user.name,html_text,is_editable,is_edited,is_pinned,liked,likes,likes.user,likes.user.name,new_approval_status,new_date_value,new_dates,new_dates.due_at,new_dates.due_on,new_dates.start_on,new_enum_value,new_enum_value.color,new_enum_value.enabled,new_enum_value.name,new_multi_enum_values,new_multi_enum_values.color,new_multi_enum_values.enabled,new_multi_enum_values.name,new_name,new_number_value,new_people_value,new_people_value.name,new_resource_subtype,new_section,new_section.name,new_text_value,num_hearts,num_likes,old_approval_status,old_date_value,old_dates,old_dates.due_at,old_dates.due_on,old_dates.start_on,old_enum_value,old_enum_value.color,old_enum_value.enabled,old_enum_value.name,old_multi_enum_values,old_multi_enum_values.color,old_multi_enum_values.enabled,old_multi_enum_values.name,old_name,old_number_value,old_people_value,old_people_value.name,old_resource_subtype,old_section,old_section.name,old_text_value,previews,previews.fallback,previews.footer,previews.header,previews.header_link,previews.html_text,previews.text,previews.title,previews.title_link,project,project.name,reaction_summary,reaction_summary.count,reaction_summary.emoji_base,reaction_summary.reacted,reaction_summary.variant,resource_subtype,source,sticker_name,story,story.created_at,story.created_by,story.created_by.name,story.resource_subtype,story.text,tag,tag.name,target,target.created_by,target.name,target.resource_subtype,task,task.created_by,task.name,task.resource_subtype,text,type`;

          const result: any = await makeAsanaRequest(context, "GET", endpoint);
          const data = deepMergeAll(result.data);

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(data);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { task_id, text, html_text, is_pinned, sticker_name } = context.payload.data;

        if (!task_id) {
          return {
            statusCode: 400,
            data: { error: "Task ID is required." },
          };
        }

        // // Normalize include: array → comma-separated string
        // let includeParam = "";
        // if (include) {
        //   if (Array.isArray(include)) {
        //     includeParam = include.join(",");
        //   } else if (typeof include === "string") {
        //     includeParam = include; // already comma-separated
        //   }
        // }

        // Asana duplicate endpoint
        const endpoint = `tasks/${task_id}/stories?opt_fields=assignee,assignee.name,created_at,created_by,created_by.name,custom_field,custom_field.date_value,custom_field.date_value.date,custom_field.date_value.date_time,custom_field.display_value,custom_field.enabled,custom_field.enum_options,custom_field.enum_options.color,custom_field.enum_options.enabled,custom_field.enum_options.name,custom_field.enum_value,custom_field.enum_value.color,custom_field.enum_value.enabled,custom_field.enum_value.name,custom_field.id_prefix,custom_field.input_restrictions,custom_field.is_formula_field,custom_field.multi_enum_values,custom_field.multi_enum_values.color,custom_field.multi_enum_values.enabled,custom_field.multi_enum_values.name,custom_field.name,custom_field.number_value,custom_field.representation_type,custom_field.text_value,custom_field.type,dependency,dependency.created_by,dependency.name,dependency.resource_subtype,duplicate_of,duplicate_of.created_by,duplicate_of.name,duplicate_of.resource_subtype,duplicated_from,duplicated_from.created_by,duplicated_from.name,duplicated_from.resource_subtype,follower,follower.name,hearted,hearts,hearts.user,hearts.user.name,html_text,is_editable,is_edited,is_pinned,liked,likes,likes.user,likes.user.name,new_approval_status,new_date_value,new_dates,new_dates.due_at,new_dates.due_on,new_dates.start_on,new_enum_value,new_enum_value.color,new_enum_value.enabled,new_enum_value.name,new_multi_enum_values,new_multi_enum_values.color,new_multi_enum_values.enabled,new_multi_enum_values.name,new_name,new_number_value,new_people_value,new_people_value.name,new_resource_subtype,new_section,new_section.name,new_text_value,num_hearts,num_likes,old_approval_status,old_date_value,old_dates,old_dates.due_at,old_dates.due_on,old_dates.start_on,old_enum_value,old_enum_value.color,old_enum_value.enabled,old_enum_value.name,old_multi_enum_values,old_multi_enum_values.color,old_multi_enum_values.enabled,old_multi_enum_values.name,old_name,old_number_value,old_people_value,old_people_value.name,old_resource_subtype,old_section,old_section.name,old_text_value,previews,previews.fallback,previews.footer,previews.header,previews.header_link,previews.html_text,previews.text,previews.title,previews.title_link,project,project.name,reaction_summary,reaction_summary.count,reaction_summary.emoji_base,reaction_summary.reacted,reaction_summary.variant,resource_subtype,source,sticker_name,story,story.created_at,story.created_by,story.created_by.name,story.resource_subtype,story.text,tag,tag.name,target,target.created_by,target.name,target.resource_subtype,task,task.created_by,task.name,task.resource_subtype,text,type`;

        // Build payload exactly as Asana expects
        const payload: any = {
          data: {},
        };

        if (text) payload.data.text = text;
        if (html_text) payload.data.html_text = html_text;
        if (is_pinned) payload.data.is_pinned = is_pinned;
        if (sticker_name) payload.data.sticker_name = sticker_name;

        // POST the request
        const result: any = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (error) {
        return handleActionError(error, context, "Duplicate Task");
      }
    },
  },
  get_story: {
    id: "get_story",
    name: "Get Story",
    title: "Get Story",
    subtitle: "Retrieve a story by its Story ID.",
    description: "Fetches a story (comment, status update, or system event) from Asana.",
    help: "Provide the Story ID to retrieve its full details.",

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
    config_fields: {
      fields: async () => {
        return [
          {
            name: "sample_task_id",
            label: "Sample Task ID (must contain a story to fetch the schema)",
            type: "string",
            optional: false,
          },
        ];
      },
    },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async () => [
        {
          name: "story_gid",
          label: "Story ID",
          type: "string",
          optional: false,
        },
      ],
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const taskID = context.payload.config_fields.sample_task_id;
          const endpoint = `tasks/${taskID}/stories?opt_fields=assignee,assignee.name,created_at,created_by,created_by.name,custom_field,custom_field.date_value,custom_field.date_value.date,custom_field.date_value.date_time,custom_field.display_value,custom_field.enabled,custom_field.enum_options,custom_field.enum_options.color,custom_field.enum_options.enabled,custom_field.enum_options.name,custom_field.enum_value,custom_field.enum_value.color,custom_field.enum_value.enabled,custom_field.enum_value.name,custom_field.id_prefix,custom_field.input_restrictions,custom_field.is_formula_field,custom_field.multi_enum_values,custom_field.multi_enum_values.color,custom_field.multi_enum_values.enabled,custom_field.multi_enum_values.name,custom_field.name,custom_field.number_value,custom_field.representation_type,custom_field.text_value,custom_field.type,dependency,dependency.created_by,dependency.name,dependency.resource_subtype,duplicate_of,duplicate_of.created_by,duplicate_of.name,duplicate_of.resource_subtype,duplicated_from,duplicated_from.created_by,duplicated_from.name,duplicated_from.resource_subtype,follower,follower.name,hearted,hearts,hearts.user,hearts.user.name,html_text,is_editable,is_edited,is_pinned,liked,likes,likes.user,likes.user.name,new_approval_status,new_date_value,new_dates,new_dates.due_at,new_dates.due_on,new_dates.start_on,new_enum_value,new_enum_value.color,new_enum_value.enabled,new_enum_value.name,new_multi_enum_values,new_multi_enum_values.color,new_multi_enum_values.enabled,new_multi_enum_values.name,new_name,new_number_value,new_people_value,new_people_value.name,new_resource_subtype,new_section,new_section.name,new_text_value,num_hearts,num_likes,old_approval_status,old_date_value,old_dates,old_dates.due_at,old_dates.due_on,old_dates.start_on,old_enum_value,old_enum_value.color,old_enum_value.enabled,old_enum_value.name,old_multi_enum_values,old_multi_enum_values.color,old_multi_enum_values.enabled,old_multi_enum_values.name,old_name,old_number_value,old_people_value,old_people_value.name,old_resource_subtype,old_section,old_section.name,old_text_value,previews,previews.fallback,previews.footer,previews.header,previews.header_link,previews.html_text,previews.text,previews.title,previews.title_link,project,project.name,reaction_summary,reaction_summary.count,reaction_summary.emoji_base,reaction_summary.reacted,reaction_summary.variant,resource_subtype,source,sticker_name,story,story.created_at,story.created_by,story.created_by.name,story.resource_subtype,story.text,tag,tag.name,target,target.created_by,target.name,target.resource_subtype,task,task.created_by,task.name,task.resource_subtype,text,type`;

          const result: any = await makeAsanaRequest(context, "GET", endpoint);
          const data = deepMergeAll(result.data);

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(data);

          // 5️⃣ Return generated schema
          return [
            ...schema,
            {
              name: "dataFound",
              label: "Data Found",
              type: "string",
              optional: false,
            },
          ];
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { story_gid } = context.payload.data;

        const endpoint = `stories/${story_gid}?opt_fields=assignee,assignee.name,created_at,created_by,created_by.name,custom_field,custom_field.date_value,custom_field.date_value.date,custom_field.date_value.date_time,custom_field.display_value,custom_field.enabled,custom_field.enum_options,custom_field.enum_options.color,custom_field.enum_options.enabled,custom_field.enum_options.name,custom_field.enum_value,custom_field.enum_value.color,custom_field.enum_value.enabled,custom_field.enum_value.name,custom_field.id_prefix,custom_field.input_restrictions,custom_field.is_formula_field,custom_field.multi_enum_values,custom_field.multi_enum_values.color,custom_field.multi_enum_values.enabled,custom_field.multi_enum_values.name,custom_field.name,custom_field.number_value,custom_field.representation_type,custom_field.text_value,custom_field.type,dependency,dependency.created_by,dependency.name,dependency.resource_subtype,duplicate_of,duplicate_of.created_by,duplicate_of.name,duplicate_of.resource_subtype,duplicated_from,duplicated_from.created_by,duplicated_from.name,duplicated_from.resource_subtype,follower,follower.name,hearted,hearts,hearts.user,hearts.user.name,html_text,is_editable,is_edited,is_pinned,liked,likes,likes.user,likes.user.name,new_approval_status,new_date_value,new_dates,new_dates.due_at,new_dates.due_on,new_dates.start_on,new_enum_value,new_enum_value.color,new_enum_value.enabled,new_enum_value.name,new_multi_enum_values,new_multi_enum_values.color,new_multi_enum_values.enabled,new_multi_enum_values.name,new_name,new_number_value,new_people_value,new_people_value.name,new_resource_subtype,new_section,new_section.name,new_text_value,num_hearts,num_likes,old_approval_status,old_date_value,old_dates,old_dates.due_at,old_dates.due_on,old_dates.start_on,old_enum_value,old_enum_value.color,old_enum_value.enabled,old_enum_value.name,old_multi_enum_values,old_multi_enum_values.color,old_multi_enum_values.enabled,old_multi_enum_values.name,old_name,old_number_value,old_people_value,old_people_value.name,old_resource_subtype,old_section,old_section.name,old_text_value,previews,previews.fallback,previews.footer,previews.header,previews.header_link,previews.html_text,previews.text,previews.title,previews.title_link,project,project.name,reaction_summary,reaction_summary.count,reaction_summary.emoji_base,reaction_summary.reacted,reaction_summary.variant,resource_subtype,source,sticker_name,story,story.created_at,story.created_by,story.created_by.name,story.resource_subtype,story.text,tag,tag.name,target,target.created_by,target.name,target.resource_subtype,task,task.created_by,task.name,task.resource_subtype,text,type`;

        const result = await makeAsanaRequest(context, "GET", endpoint);

        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Get Story");
      }
    },
  },
  update_story: {
    id: "update_story",
    name: "Update Story",
    title: "Update Story",
    subtitle: "Update a story's text or pinned state.",
    description: "Updates a story by changing its text, HTML text, or pinned state.",
    help: "Provide the Story ID and the fields you want to update.",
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
    config_fields: {
      fields: async () => {
        return [
          {
            name: "sample_task_id",
            label: "Sample Task ID (must contain a story to fetch the schema)",
            type: "string",
            optional: false,
          },
        ];
      },
    },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async () => {
        const options = [
          { label: "Green Checkmark", value: "green_checkmark" },
          { label: "People Dancing", value: "people_dancing" },
          { label: "Dancing Unicorn", value: "dancing_unicorn" },
          { label: "Heart", value: "heart" },
          { label: "Party Popper", value: "party_popper" },
          { label: "People Waving Flags", value: "people_waving_flags" },
          { label: "Splashing Narwhal", value: "splashing_narwhal" },
          { label: "Trophy", value: "trophy" },
          { label: "Yeti Riding Unicorn", value: "yeti_riding_unicorn" },
          { label: "Celebrating People", value: "celebrating_people" },
          { label: "Determined Climbers", value: "determined_climbers" },
          { label: "Phoenix Spreading Love", value: "phoenix_spreading_love" },
        ];
        return [
          {
            name: "story_gid",
            label: "Story ID",
            type: "string",
            optional: false,
          },
          {
            name: "text",
            label: "Text",
            type: "string",
            optional: true,
          },
          {
            name: "html_text",
            label: "HTML Text",
            type: "string",
            optional: true,
          },
          {
            name: "is_pinned",
            label: "Is Pinned",
            type: "boolean",
            control_type: "select",
            pick_list: [
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ],
            optional: true,
          },

          // {
          //   name: "sticker_name",
          //   label: "Sticker Name",
          //   type: "string",
          //   control_type: "select",
          //   pick_list: options,
          //   optional: true,
          // },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const taskID = context.payload.config_fields.sample_task_id;
          const endpoint = `tasks/${taskID}/stories?opt_fields=assignee,assignee.name,created_at,created_by,created_by.name,custom_field,custom_field.date_value,custom_field.date_value.date,custom_field.date_value.date_time,custom_field.display_value,custom_field.enabled,custom_field.enum_options,custom_field.enum_options.color,custom_field.enum_options.enabled,custom_field.enum_options.name,custom_field.enum_value,custom_field.enum_value.color,custom_field.enum_value.enabled,custom_field.enum_value.name,custom_field.id_prefix,custom_field.input_restrictions,custom_field.is_formula_field,custom_field.multi_enum_values,custom_field.multi_enum_values.color,custom_field.multi_enum_values.enabled,custom_field.multi_enum_values.name,custom_field.name,custom_field.number_value,custom_field.representation_type,custom_field.text_value,custom_field.type,dependency,dependency.created_by,dependency.name,dependency.resource_subtype,duplicate_of,duplicate_of.created_by,duplicate_of.name,duplicate_of.resource_subtype,duplicated_from,duplicated_from.created_by,duplicated_from.name,duplicated_from.resource_subtype,follower,follower.name,hearted,hearts,hearts.user,hearts.user.name,html_text,is_editable,is_edited,is_pinned,liked,likes,likes.user,likes.user.name,new_approval_status,new_date_value,new_dates,new_dates.due_at,new_dates.due_on,new_dates.start_on,new_enum_value,new_enum_value.color,new_enum_value.enabled,new_enum_value.name,new_multi_enum_values,new_multi_enum_values.color,new_multi_enum_values.enabled,new_multi_enum_values.name,new_name,new_number_value,new_people_value,new_people_value.name,new_resource_subtype,new_section,new_section.name,new_text_value,num_hearts,num_likes,old_approval_status,old_date_value,old_dates,old_dates.due_at,old_dates.due_on,old_dates.start_on,old_enum_value,old_enum_value.color,old_enum_value.enabled,old_enum_value.name,old_multi_enum_values,old_multi_enum_values.color,old_multi_enum_values.enabled,old_multi_enum_values.name,old_name,old_number_value,old_people_value,old_people_value.name,old_resource_subtype,old_section,old_section.name,old_text_value,previews,previews.fallback,previews.footer,previews.header,previews.header_link,previews.html_text,previews.text,previews.title,previews.title_link,project,project.name,reaction_summary,reaction_summary.count,reaction_summary.emoji_base,reaction_summary.reacted,reaction_summary.variant,resource_subtype,source,sticker_name,story,story.created_at,story.created_by,story.created_by.name,story.resource_subtype,story.text,tag,tag.name,target,target.created_by,target.name,target.resource_subtype,task,task.created_by,task.name,task.resource_subtype,text,type`;

          const result: any = await makeAsanaRequest(context, "GET", endpoint);
          const data = deepMergeAll(result.data);

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(data);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { story_gid, text, html_text, is_pinned, sticker_name } = context.payload.data;

        const payload: any = { data: {} };
        if (text) payload.data.text = text;
        if (html_text) payload.data.html_text = html_text;
        if (is_pinned) payload.data.is_pinned = is_pinned === "true";
        // if(sticker_name)payload.data.sticker_name=sticker_name

        const endpoint = `stories/${story_gid}?opt_fields=assignee,assignee.name,created_at,created_by,created_by.name,custom_field,custom_field.date_value,custom_field.date_value.date,custom_field.date_value.date_time,custom_field.display_value,custom_field.enabled,custom_field.enum_options,custom_field.enum_options.color,custom_field.enum_options.enabled,custom_field.enum_options.name,custom_field.enum_value,custom_field.enum_value.color,custom_field.enum_value.enabled,custom_field.enum_value.name,custom_field.id_prefix,custom_field.input_restrictions,custom_field.is_formula_field,custom_field.multi_enum_values,custom_field.multi_enum_values.color,custom_field.multi_enum_values.enabled,custom_field.multi_enum_values.name,custom_field.name,custom_field.number_value,custom_field.representation_type,custom_field.text_value,custom_field.type,dependency,dependency.created_by,dependency.name,dependency.resource_subtype,duplicate_of,duplicate_of.created_by,duplicate_of.name,duplicate_of.resource_subtype,duplicated_from,duplicated_from.created_by,duplicated_from.name,duplicated_from.resource_subtype,follower,follower.name,hearted,hearts,hearts.user,hearts.user.name,html_text,is_editable,is_edited,is_pinned,liked,likes,likes.user,likes.user.name,new_approval_status,new_date_value,new_dates,new_dates.due_at,new_dates.due_on,new_dates.start_on,new_enum_value,new_enum_value.color,new_enum_value.enabled,new_enum_value.name,new_multi_enum_values,new_multi_enum_values.color,new_multi_enum_values.enabled,new_multi_enum_values.name,new_name,new_number_value,new_people_value,new_people_value.name,new_resource_subtype,new_section,new_section.name,new_text_value,num_hearts,num_likes,old_approval_status,old_date_value,old_dates,old_dates.due_at,old_dates.due_on,old_dates.start_on,old_enum_value,old_enum_value.color,old_enum_value.enabled,old_enum_value.name,old_multi_enum_values,old_multi_enum_values.color,old_multi_enum_values.enabled,old_multi_enum_values.name,old_name,old_number_value,old_people_value,old_people_value.name,old_resource_subtype,old_section,old_section.name,old_text_value,previews,previews.fallback,previews.footer,previews.header,previews.header_link,previews.html_text,previews.text,previews.title,previews.title_link,project,project.name,reaction_summary,reaction_summary.count,reaction_summary.emoji_base,reaction_summary.reacted,reaction_summary.variant,resource_subtype,source,sticker_name,story,story.created_at,story.created_by,story.created_by.name,story.resource_subtype,story.text,tag,tag.name,target,target.created_by,target.name,target.resource_subtype,task,task.created_by,task.name,task.resource_subtype,text,type`;

        const result = await makeAsanaRequest(context, "PUT", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Update Story");
      }
    },
  },
  delete_story: {
    id: "delete_story",
    name: "Delete Story",
    title: "Delete Story",
    subtitle: "Delete a story by its Story ID.",
    description: "Deletes a story (comment or update) from an Asana task.",
    help: "Provide the Story ID to delete.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async () => [
        {
          name: "story_gid",
          label: "Story ID",
          type: "string",
          optional: false,
        },
      ],
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async () => [
        { name: "success", type: "string" },
        { name: "message", type: "string" },
      ],
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { story_gid } = context.payload.data;

        const endpoint = `stories/${story_gid}`;

        const result = await makeAsanaRequest(context, "DELETE", endpoint);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "Story deleted successfully",
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Delete Story");
      }
    },
  },

  create_team: {
    id: "create_team",
    name: "Create Team",
    title: "Create Team",
    subtitle: "Create a new team inside a workspace.",
    description: "Creates a new Asana team within the specified organization or workspace.",
    help: "Provide the workspace ID and team name. Optionally set description and privacy settings.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    pick_lists: {
      getAllWorkspaces,
    },

    input_schema: {
      fields: async (context: AppContext) => {
        const workspaces = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace ID",
            type: "string",
            control_type: "select",
            pick_list: workspaces,
            optional: true,
          },
          {
            name: "name",
            label: "Team Name",
            type: "string",
            optional: true,
          },
          {
            name: "description",
            label: "Description",
            type: "string",
            optional: true,
          },
          {
            name: "html_description",
            label: "HTML Description",
            type: "string",
            optional: true,
          },
          {
            name: "visibility",
            label: "Visibility",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Secret", value: "secret" },
              { label: "Request To Join", value: "request_to_join" },
              { label: "Public", value: "public" },
            ],
            optional: true,
          },
          {
            name: "edit_team_name_or_description_access_level",
            label: "Edit Team Name Or Description Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "edit_team_visibility_or_trash_team_access_level",
            label: "Edit Team Visibility Or Trash Team Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "member_invite_management_access_level",
            label: "Member Invite Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "guest_invite_management_access_level",
            label: "Guest Invite Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "join_request_management_access_level",
            label: "Join Request Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "team_member_removal_access_level",
            label: "Team Memeber Removal Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "team_content_management_access_level",
            label: "Team Content Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "No Restriction", value: "no_restriction" },
            ],
            optional: true,
          },
          {
            name: "endorsed",
            label: "Endorsed",
            type: "boolean",
            control_type: "select",
            pick_list: [
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ],
            optional: true,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "team",
            name: "Marketing",
            description: "All developers should be members of this team.",
            html_description: "<body><em>All</em> developers should be members of this team.</body>",
            organization: {
              gid: "12345",
              resource_type: "workspace",
              name: "My Company Workspace",
            },
            permalink_url: "https://app.asana.com/0/resource/123456789/list",
            visibility: "secret",
            edit_team_name_or_description_access_level: "all_team_members",
            edit_team_visibility_or_trash_team_access_level: "all_team_members",
            member_invite_management_access_level: "all_team_members",
            guest_invite_management_access_level: "all_team_members",
            join_request_management_access_level: "all_team_members",
            team_member_removal_access_level: "all_team_members",
            team_content_management_access_level: "no_restriction",
            endorsed: false,
            custom_field_settings: [
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
            ],
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext) => {
      try {
        const data = context.payload.data;

        const {
          workspace_id,
          name,
          description,
          html_description,
          visibility,
          edit_team_name_or_description_access_level,
          edit_team_visibility_or_trash_team_access_level,
          member_invite_management_access_level,
          guest_invite_management_access_level,
          join_request_management_access_level,
          team_member_removal_access_level,
          team_content_management_access_level,
          endorsed,
        } = data;

        // ------------------------------------------------------------
        // Correct endpoint
        // Asana API uses /organizations/{org_gid}/teams to create teams
        // workspace_id may be an organization GID → both work in this endpoint
        // ------------------------------------------------------------
        const endpoint = `teams?opt_fields=name,description,html_description,visibility,endorsed,permalink_url,organization,organization.name,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.number_value,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,edit_team_name_or_description_access_level,edit_team_visibility_or_trash_team_access_level,member_invite_management_access_level,guest_invite_management_access_level,join_request_management_access_level,team_member_removal_access_level,team_content_management_access_level
  `;

        // ------------------------------------------------------------
        // Build payload
        // ------------------------------------------------------------
        const payload: any = {
          data: {
            name,
            description: description || undefined,
            html_description: html_description || undefined,
            visibility: visibility || undefined,

            edit_team_name_or_description_access_level: edit_team_name_or_description_access_level || undefined,

            edit_team_visibility_or_trash_team_access_level:
              edit_team_visibility_or_trash_team_access_level || undefined,

            member_invite_management_access_level: member_invite_management_access_level || undefined,

            guest_invite_management_access_level: guest_invite_management_access_level || undefined,

            join_request_management_access_level: join_request_management_access_level || undefined,

            team_member_removal_access_level: team_member_removal_access_level || undefined,

            team_content_management_access_level: team_content_management_access_level || undefined,

            endorsed: endorsed === "true" ? true : endorsed === "false" ? false : undefined,
            organization: workspace_id || undefined,
          },
        };

        // Remove undefined fields (clean payload)
        Object.keys(payload.data).forEach((key) => {
          if (payload.data[key] === undefined) delete payload.data[key];
        });

        // ------------------------------------------------------------
        // Make API request
        // ------------------------------------------------------------
        const result = await makeAsanaRequest(context, "POST", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Create Team");
      }
    },
  },
  get_team: {
    id: "get_team",
    name: "Get Team",
    title: "Get Team",
    subtitle: "Retrieve details of a specific Asana team.",
    description: "Fetch a team using the Team GID.",
    help: "Enter a valid Team ID to retrieve the team details.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => [
        {
          name: "team_id",
          label: "Team ID",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            dataFound: "trew",
            gid: "12345",
            resource_type: "team",
            name: "Marketing",
            description: "All developers should be members of this team.",
            html_description: "<body><em>All</em> developers should be members of this team.</body>",
            organization: {
              gid: "12345",
              resource_type: "workspace",
              name: "My Company Workspace",
            },
            permalink_url: "https://app.asana.com/0/resource/123456789/list",
            visibility: "secret",
            edit_team_name_or_description_access_level: "all_team_members",
            edit_team_visibility_or_trash_team_access_level: "all_team_members",
            member_invite_management_access_level: "all_team_members",
            guest_invite_management_access_level: "all_team_members",
            join_request_management_access_level: "all_team_members",
            team_member_removal_access_level: "all_team_members",
            team_content_management_access_level: "no_restriction",
            endorsed: false,
            custom_field_settings: [
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
            ],
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { team_id } = context.payload.data;

        if (!team_id) {
          return {
            statusCode: 400,
            data: { error: "Team ID is required." },
          };
        }

        const endpoint = `teams/${team_id}`;

        const result = await makeAsanaRequest(context, "GET", endpoint);
        if (result.data?.error || result.data?.errors) {
          if (result.statusCode === 404 || String(result.data.error).toLowerCase().includes("not found")) {
            return { statusCode: 200, data: { dataFound: false } };
          }
          return result;
        }

        // 4️⃣ Handle empty or malformed responses
        if (!result.data || Object.keys(result.data).length === 0) {
          return { statusCode: 200, data: { dataFound: false } };
        }

        // ✅ 5️⃣ Success — Quote found
        return {
          statusCode: result.statusCode,
          data: {
            ...result.data,
            dataFound: true,
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Get Team");
      }
    },
  },
  update_team: {
    id: "update_team",
    name: "Update Team",
    title: "Update Team",
    subtitle: "Modify details of a team.",
    description: "Update an existing Asana team's name, description, or privacy settings.",
    help: "Provide the Team ID and the new values you want to update.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    input_schema: {
      fields: async (context: AppContext) => {
        const workspaces = await getAllWorkspaces(context);
        return [
          {
            name: "team_id",
            label: "Team ID",
            type: "string",
            optional: false,
          },
          {
            name: "workspace_id",
            label: "Workspace ID",
            type: "string",
            control_type: "select",
            pick_list: workspaces,
            optional: true,
          },
          {
            name: "name",
            label: "Team Name",
            type: "string",
            optional: true,
          },
          {
            name: "description",
            label: "Description",
            type: "string",
            optional: true,
          },
          {
            name: "html_description",
            label: "HTML Description",
            type: "string",
            optional: true,
          },
          {
            name: "visibility",
            label: "Visibility",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Secret", value: "secret" },
              { label: "Request To Join", value: "request_to_join" },
              { label: "Public", value: "public" },
            ],
            optional: true,
          },
          {
            name: "edit_team_name_or_description_access_level",
            label: "Edit Team Name Or Description Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "edit_team_visibility_or_trash_team_access_level",
            label: "Edit Team Visibility Or Trash Team Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "member_invite_management_access_level",
            label: "Member Invite Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "guest_invite_management_access_level",
            label: "Guest Invite Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "join_request_management_access_level",
            label: "Join Request Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "team_member_removal_access_level",
            label: "Team Memeber Removal Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "All Team Members", value: "all_team_members" },
            ],
            optional: true,
          },
          {
            name: "team_content_management_access_level",
            label: "Team Content Management Access Level",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "Only Team Admins", value: "only_team_admins" },
              { label: "No Restriction", value: "no_restriction" },
            ],
            optional: true,
          },
          {
            name: "endorsed",
            label: "Endorsed",
            type: "boolean",
            control_type: "select",
            pick_list: [
              { label: "True", value: "true" },
              { label: "False", value: "false" },
            ],
            optional: true,
          },
        ];
      },
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "team",
            name: "Marketing",
            description: "All developers should be members of this team.",
            html_description: "<body><em>All</em> developers should be members of this team.</body>",
            organization: {
              gid: "12345",
              resource_type: "workspace",
              name: "My Company Workspace",
            },
            permalink_url: "https://app.asana.com/0/resource/123456789/list",
            visibility: "secret",
            edit_team_name_or_description_access_level: "all_team_members",
            edit_team_visibility_or_trash_team_access_level: "all_team_members",
            member_invite_management_access_level: "all_team_members",
            guest_invite_management_access_level: "all_team_members",
            join_request_management_access_level: "all_team_members",
            team_member_removal_access_level: "all_team_members",
            team_content_management_access_level: "no_restriction",
            endorsed: false,
            custom_field_settings: [
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
              {
                gid: "12345",
                resource_type: "custom_field_setting",
                project: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                is_important: false,
                parent: {
                  gid: "12345",
                  resource_type: "project",
                  name: "Stuff to buy",
                },
                custom_field: {
                  gid: "12345",
                  resource_type: "custom_field",
                  name: "Status",
                  type: "text",
                  enum_options: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  enabled: true,
                  representation_type: "number",
                  id_prefix: "ID",
                  input_restrictions: "task",
                  is_formula_field: false,
                  date_value: {
                    date: "2024-08-23",
                    date_time: "2024-08-23T22:00:00.000Z",
                  },
                  enum_value: {
                    gid: "12345",
                    resource_type: "enum_option",
                    name: "Low",
                    enabled: true,
                    color: "blue",
                  },
                  multi_enum_values: [
                    {
                      gid: "12345",
                      resource_type: "enum_option",
                      name: "Low",
                      enabled: true,
                      color: "blue",
                    },
                  ],
                  number_value: 5.2,
                  text_value: "Some Value",
                  display_value: "blue",
                  description: "Development team priority",
                  precision: 2,
                  format: "custom",
                  currency_code: "EUR",
                  custom_label: "gold pieces",
                  custom_label_position: "suffix",
                  is_global_to_workspace: true,
                  has_notifications_enabled: true,
                  asana_created_field: "priority",
                  is_value_read_only: false,
                  created_by: {
                    gid: "12345",
                    resource_type: "user",
                    name: "Greg Sanchez",
                  },
                  people_value: [
                    {
                      gid: "12345",
                      resource_type: "user",
                      name: "Greg Sanchez",
                    },
                  ],
                  reference_value: [
                    {
                      gid: "12345",
                      resource_type: "task",
                      name: "Bug Task",
                    },
                  ],
                  privacy_setting: "public_with_guests",
                  default_access_level: "user",
                  resource_subtype: "text",
                },
              },
            ],
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { team_id, ...data } = context.payload.data;

        const {
          workspace_id,
          name,
          description,
          html_description,
          visibility,
          edit_team_name_or_description_access_level,
          edit_team_visibility_or_trash_team_access_level,
          member_invite_management_access_level,
          guest_invite_management_access_level,
          join_request_management_access_level,
          team_member_removal_access_level,
          team_content_management_access_level,
          endorsed,
        } = data;

        // ------------------------------------------------------------
        // Correct endpoint
        // Asana API uses /organizations/{org_gid}/teams to create teams
        // workspace_id may be an organization GID → both work in this endpoint
        // ------------------------------------------------------------
        const endpoint = `teams/${team_id}?opt_fields=name,description,html_description,visibility,endorsed,permalink_url,organization,organization.name,custom_field_settings,custom_field_settings.is_important,custom_field_settings.parent,custom_field_settings.parent.name,custom_field_settings.project,custom_field_settings.project.name,custom_field_settings.custom_field,custom_field_settings.custom_field.asana_created_field,custom_field_settings.custom_field.created_by,custom_field_settings.custom_field.created_by.name,custom_field_settings.custom_field.currency_code,custom_field_settings.custom_field.custom_label,custom_field_settings.custom_field.custom_label_position,custom_field_settings.custom_field.date_value,custom_field_settings.custom_field.date_value.date,custom_field_settings.custom_field.date_value.date_time,custom_field_settings.custom_field.default_access_level,custom_field_settings.custom_field.description,custom_field_settings.custom_field.display_value,custom_field_settings.custom_field.enabled,custom_field_settings.custom_field.enum_options,custom_field_settings.custom_field.enum_options.color,custom_field_settings.custom_field.enum_options.enabled,custom_field_settings.custom_field.enum_options.name,custom_field_settings.custom_field.enum_value,custom_field_settings.custom_field.enum_value.color,custom_field_settings.custom_field.enum_value.enabled,custom_field_settings.custom_field.enum_value.name,custom_field_settings.custom_field.format,custom_field_settings.custom_field.has_notifications_enabled,custom_field_settings.custom_field.id_prefix,custom_field_settings.custom_field.input_restrictions,custom_field_settings.custom_field.is_formula_field,custom_field_settings.custom_field.is_global_to_workspace,custom_field_settings.custom_field.is_value_read_only,custom_field_settings.custom_field.multi_enum_values,custom_field_settings.custom_field.multi_enum_values.color,custom_field_settings.custom_field.multi_enum_values.enabled,custom_field_settings.custom_field.multi_enum_values.name,custom_field_settings.custom_field.name,custom_field_settings.custom_field.number_value,custom_field_settings.custom_field.people_value,custom_field_settings.custom_field.people_value.name,custom_field_settings.custom_field.precision,custom_field_settings.custom_field.privacy_setting,custom_field_settings.custom_field.reference_value,custom_field_settings.custom_field.reference_value.name,custom_field_settings.custom_field.representation_type,custom_field_settings.custom_field.resource_subtype,custom_field_settings.custom_field.text_value,custom_field_settings.custom_field.type,edit_team_name_or_description_access_level,edit_team_visibility_or_trash_team_access_level,member_invite_management_access_level,guest_invite_management_access_level,join_request_management_access_level,team_member_removal_access_level,team_content_management_access_level
  `;

        // ------------------------------------------------------------
        // Build payload
        // ------------------------------------------------------------
        const payload: any = {
          data: {
            name: name || undefined,
            description: description || undefined,
            html_description: html_description || undefined,
            visibility: visibility || undefined,

            edit_team_name_or_description_access_level: edit_team_name_or_description_access_level || undefined,

            edit_team_visibility_or_trash_team_access_level:
              edit_team_visibility_or_trash_team_access_level || undefined,

            member_invite_management_access_level: member_invite_management_access_level || undefined,

            guest_invite_management_access_level: guest_invite_management_access_level || undefined,

            join_request_management_access_level: join_request_management_access_level || undefined,

            team_member_removal_access_level: team_member_removal_access_level || undefined,

            team_content_management_access_level: team_content_management_access_level || undefined,

            endorsed: endorsed === "true" ? true : endorsed === "false" ? false : undefined,
            organization: workspace_id || undefined,
          },
        };

        // Remove undefined fields (clean payload)
        Object.keys(payload.data).forEach((key) => {
          if (payload.data[key] === undefined) delete payload.data[key];
        });

        // ------------------------------------------------------------
        // Make API request
        // ------------------------------------------------------------
        const result = await makeAsanaRequest(context, "PUT", endpoint, payload);

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Create Team");
      }
    },
  },
  add_user_to_team: {
    id: "add_user_to_team",
    name: "Add User to Team",
    title: "Add User to Team",
    subtitle: "Add a user to a team.",
    description: "Adds a user to an Asana team.",
    help: "Provide team ID and user ID to add them to the team.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },
    pick_lists: {
      getAllUsersForWorkspace,
    },

    input_schema: {
      fields: async (context: AppContext) => [
        {
          name: "team_id",
          label: "Team ID",
          type: "string",
          optional: false,
        },
        {
          name: "user_id",
          label: "User ID/Email",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async (context: AppContext): Promise<any> => {
        try {
          const sampleData = {
            gid: "12345",
            resource_type: "team_membership",
            user: {
              gid: "12345",
              resource_type: "user",
              name: "Greg Sanchez",
            },
            team: {
              gid: "12345",
              resource_type: "team",
              name: "Marketing",
            },
            is_guest: false,
            is_limited_access: false,
            is_admin: false,
          };

          // 4️⃣ Generate flat schema
          const schema = flattenAndGenerateSchema(sampleData);

          // 5️⃣ Return generated schema
          return schema;
        } catch (error: any) {
          return flattenAndGenerateSchema({
            error: "Failed to generate output schema",
            details: error?.message,
          });
        }
      },
    },

    execute: async (context: AppContext) => {
      try {
        const { team_id, user_id } = context.payload.data;

        const endpoint = `teams/${team_id}/addUser`;

        const payload = { data: { user: user_id } };

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: result.data,
        };
      } catch (err) {
        return handleActionError(err, context, "Add User To Team");
      }
    },
  },
  remove_user_from_team: {
    id: "remove_user_from_team",
    name: "Remove User From Team",
    title: "Remove User From Team",
    subtitle: "Remove a user from a team.",
    description: "Detaches a user from a specific Asana team.",
    help: "Provide Team ID and User ID to remove them.",
    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },
    input_schema: {
      fields: async () => [
        {
          name: "team_id",
          label: "Team ID",
          type: "string",
          optional: false,
        },
        {
          name: "user_id",
          label: "User ID/Email",
          type: "string",
          optional: false,
        },
      ],
    },

    output_schema: {
      fields: async () => [
        { name: "success", type: "string" },
        { name: "message", type: "string" },
      ],
    },

    execute: async (context: AppContext) => {
      try {
        const { team_id, user_id } = context.payload.data;

        const endpoint = `teams/${team_id}/removeUser`;

        const payload = { data: { user: user_id } };

        const result = await makeAsanaRequest(context, "POST", endpoint, payload);
        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        return {
          statusCode: result.statusCode,
          data: {
            success: "true",
            message: "User removed from team.",
          },
        };
      } catch (err) {
        return handleActionError(err, context, "Remove User From Team");
      }
    },
  },

  create_attachment: {
    id: "create_attachment",
    name: "Create Attachment",
    title: "Create Attachment",
    subtitle: "Upload a file or attach an external link.",
    description: "Supports Base64, public URL uploads, and external link attachments.",
    help: "Choose subtype 'external' for link attachment.",
    has_config_fields: false,
    display_priority: 3,

    input_schema: {
      fields: async () => [
        {
          name: "parent_gid",
          type: "string",
          optional: false,
          label: "Parent ID",
        },
        {
          name: "file_name",
          type: "string",
          optional: true,
          label: "File Name",
        },
        { name: "file_url", type: "string", optional: true, label: "File URL" },
        {
          name: "file_base64",
          type: "string",
          optional: true,
          label: "File Base64",
        },
        {
          name: "resource_subtype",
          label: "Resource Sub Type",
          type: "string",
          control_type: "select",
          pick_list: [
            { label: "asana", value: "asana" },
            { label: "external", value: "external" },
          ],

          optional: false,
        },
        {
          name: "external_url",
          type: "string",
          optional: true,
          label: "External Url",
        },
        {
          name: "external_name",
          type: "string",
          optional: true,
          label: "External Name",
        },
      ],
    },

    output_schema: {
      fields: async () =>
        flattenAndGenerateSchema({
          gid: "12345",
          resource_type: "attachment",
          name: "Screenshot.png",
          resource_subtype: "dropbox",
          created_at: "2012-02-22T02:06:58.147Z",
          download_url: "https://s3.amazonaws.com/assets/123/Screenshot.png",
          permanent_url: "https://app.asana.com/app/asana/-/get_asset?asset_id=1234567890",
          host: "dropbox",
          parent: {
            gid: "12345",
            resource_type: "task",
            name: "Bug Task",
            resource_subtype: "default_task",
            created_by: {
              gid: "1111",
              resource_type: "user",
            },
          },
          size: 12345,
          view_url: "https://www.dropbox.com/s/123/Screenshot.png",
          connected_to_app: true,
        }),
    },

    execute: async (context: AppContext) => {
      try {
        const data = context.payload.data;
        const { parent_gid, file_name, file_url, file_base64, resource_subtype, external_url, external_name }: any =
          data;

        // External link
        if (resource_subtype === "external") {
          if (!external_url || !external_name) {
            return {
              statusCode: 400,
              data: {
                error: "external_url and external_name are required for external attachments",
              },
            };
          }
          return await uploadExternalAttachment(context, parent_gid, external_url, external_name);
        }

        // Normal upload
        if (!file_name) {
          return {
            statusCode: 400,
            data: { error: "file_name required for file upload" },
          };
        }

        if (!file_url && !file_base64) {
          return {
            statusCode: 400,
            data: { error: "Provide file_url or file_base64" },
          };
        }

        return await uploadFileToAsana(context, parent_gid, file_name, file_base64, file_url);
      } catch (err) {
        return handleActionError(err, context, "Create Attachment");
      }
    },
  },
  typeahead_workspace: {
    id: "typeahead_workspace",
    name: "Typeahead Search",
    title: "Typeahead Search",
    subtitle: "Search users, projects, tags, tasks, or teams in a workspace.",
    description: "Performs a fast typeahead search within an Asana workspace",
    help: "Provide a Workspace ID and a search query. Optionally filter by resource type such as user, project, tag, task, or team.",

    display_priority: 3,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: false,
    retry_on_response: [500, 502, 503, 504],
    retry_on_request: ["GET"],
    max_retries: 3,
    batch_size: 0,
    cursor_enabled: true,
    config_fields: { fields: async () => [] },
    sample: { fields: async () => [] },

    // 🧱 Input Schema
    input_schema: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);

        return [
          {
            name: "workspace_id",
            label: "Workspace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
          {
            name: "query",
            label: "Search Query",
            type: "string",
            optional: true,
          },
          {
            name: "resource_type",
            label: "Resource Type",
            type: "string",
            control_type: "select",
            pick_list: [
              { label: "User", value: "user" },
              { label: "Project", value: "project" },
              { label: "Tag", value: "tag" },

              { label: "Task", value: "task" },
              { label: "Goal", value: "goal" },
              { label: "Custom Field", value: "custom_field" },

              { label: "Team", value: "team" },
              { label: "Portfolio", value: "portfolio" },
              { label: "Project Template", value: "project_template" },
            ],
            optional: false,
          },

          {
            name: "count",
            label: "Result Count",
            type: "number",
            optional: true,
          },
        ];
      },
    },

    // 🧱 Output Schema
    output_schema: {
      fields: async () => {
        const sample = {
          apiresponse: [
            {
              gid: "12345",
              resource_type: "task",
              name: "Bug Task",
            },
            {
              gid: "12345",
              resource_type: "task",
              name: "Bug Task",
            },
          ],
          stringifyresponse: "",
        };
        const output = flattenAndGenerateSchema(sample);
        return output;
      },
    },

    // 🚀 Execute
    execute: async (context: AppContext): Promise<ExecutionPayload> => {
      try {
        const { query, resource_type, count, workspace_id }: any = context.payload.data;

        if (!workspace_id || !resource_type) {
          return {
            statusCode: 400,
            data: {
              error: "Workspace ID and resource type are required.",
            },
          };
        }

        // ✅ Always stringify params
        const params = new URLSearchParams();

        if (query) {
          params.append("query", query);
        }

        params.append("resource_type", resource_type);

        if (count) {
          params.append("count", String(count));
        }

        const endpoint = `workspaces/${workspace_id}/typeahead?opt_fields=name&${params.toString()}`;

        const result = await makeAsanaRequest(context, "GET", endpoint);
        // console.log("result",result)

        if (result?.data?.error || result?.data?.errors) {
          return result;
        }

        const stringify = JSON.stringify(result.data);

        return {
          statusCode: result.statusCode,
          data: {
            apiresponse: result.data,
            stringifyresponse: stringify,
          },
        };
      } catch (error) {
        return handleActionError(error, context, "Typeahead Workspace");
      }
    },
  },
};
const triggerMap: any = {
  new_task_created_in_project: {
    type: "webhook",
    hook_type: "per_event",
    id: "new_task_created_in_project",

    // ---------- UI LABELS ----------
    name: "New Task Created",
    title: "New Task Created",
    subtitle: "Triggers instantly when a new task is created in a project.",
    description: "Receives real-time events from Asana whenever a new task is added to the selected project.",
    help: "Asana sends two events for each task creation — one for the project and one for the section. Your workflow can filter which one to use.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    pick_lists: {
      getAllProject,
    },

    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    sample: async (): Promise<any> => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            action: "added",
            parent: {
              gid: "1212065294642121",
              resource_type: "project",
            },
            resource: {
              gid: "1212261076184509",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            created_at: "2025-12-04T14:46:05.172Z",
          },
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            action: "added",
            parent: {
              gid: "1212065294642125",
              resource_type: "section",
            },
            resource: {
              gid: "1212261076184509",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            created_at: "2025-12-04T14:46:05.271Z",
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              action: "added",
              parent: {
                gid: "1212065294642121",
                resource_type: "project",
              },
              resource: {
                gid: "1212261076184509",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              created_at: "2025-12-04T14:46:05.172Z",
            },
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              action: "added",
              parent: {
                gid: "1212065294642125",
                resource_type: "section",
              },
              resource: {
                gid: "1212261076184509",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              created_at: "2025-12-04T14:46:05.271Z",
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "new_task_created_in_project",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to NEW TASK CREATED webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { project_id } = context.payload.config_fields;

      if (!project_id) {
        return {
          statusCode: 400,
          data: { error: "Project ID  is required to create webhook." },
        };
      }

      // 🔥 Asana filter for NEW TASK CREATED
      const filters = [
        {
          resource_type: "task",
          action: "added",
        },
      ];

      const payload = {
        data: {
          resource: project_id,
          target: webhookEndpoint,
          filters,
        },
      };

      //console.log("📨 Webhook Subscribe Body:", JSON.stringify(payload, null, 2));

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);

      // console.log("📬 Subscription Result:", result);

      // Handle errors
      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };
      // console.log("Subscription SuccessFull id and url", result.data.gid, webhookEndpoint);
      // Success
      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the New Task Created Webhook and the id", webhookId);

      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);
        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: { "X-Hook-Signature": signature },
        };
      }
      if (signature) {
        return {
          headers: { "X-Hook-Signature": signature },
          type: "raw_challenge",
          body: { "X-Hook-Signature": signature },
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        // context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },

    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  task_updated_in_project: {
    type: "webhook",
    hook_type: "per_event",
    id: "task_updated_in_project",

    // ---------- UI LABELS ----------
    name: "Task Updated",
    title: "Task Updated",
    subtitle: "Triggers instantly when a task is updated inside a project.",
    description: "Receives real-time events from Asana whenever a task inside the selected project is modified.",
    help: "Asana sends multiple update events depending on what changed (fields, metadata, section movement, assignment, due date etc.). Use filters in your workflow to refine behavior.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,
    pick_lists: {
      getAllProject,
    },

    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "WorkSpace ID",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },

          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    sample: async (): Promise<any> => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:04:24.524Z",
            action: "changed",
            parent: null,
            resource: {
              gid: "1212302478413336",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            change: {
              field: "custom_fields",
              action: "changed",
              new_value: {
                gid: "1212065294642126",
                resource_type: "custom_field",
                resource_subtype: "enum",
                enum_value: {
                  gid: "1212065294642129",
                  resource_type: "enum_option",
                },
              },
            },
          },
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:04:24.524Z",
            action: "changed",
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            resource: {
              gid: "1212302478413336",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            change: {
              field: "custom_fields",
              action: "changed",
              new_value: {
                gid: "1212065294642126",
                resource_type: "custom_field",
                resource_subtype: "enum",
                enum_value: {
                  gid: "1212065294642129",
                  resource_type: "enum_option",
                },
              },
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:04:24.524Z",
              action: "changed",
              parent: null,
              resource: {
                gid: "1212302478413336",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              change: {
                field: "custom_fields",
                action: "changed",
                new_value: {
                  gid: "1212065294642126",
                  resource_type: "custom_field",
                  resource_subtype: "enum",
                  enum_value: {
                    gid: "1212065294642129",
                    resource_type: "enum_option",
                  },
                },
              },
            },
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:04:24.524Z",
              action: "changed",
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              resource: {
                gid: "1212302478413336",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              change: {
                field: "custom_fields",
                action: "changed",
                new_value: {
                  gid: "1212065294642126",
                  resource_type: "custom_field",
                  resource_subtype: "enum",
                  enum_value: {
                    gid: "1212065294642129",
                    resource_type: "enum_option",
                  },
                },
              },
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "task_updated_in_project",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to UPDATED TASK webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { project_id } = context.payload.config_fields;

      if (!project_id) {
        return {
          statusCode: 400,
          data: { error: "Project ID  is required to create webhook." },
        };
      }

      // 🔥 Asana filter for NEW TASK CREATED
      const filters = [
        {
          resource_type: "task",
          action: "changed",
        },
      ];

      const payload = {
        data: {
          resource: project_id,
          target: webhookEndpoint,
          filters,
        },
      };

      // console.log("📨 Webhook Subscribe Body:", JSON.stringify(payload, null, 2));

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);

      // console.log("📬 Subscription Result:", result);

      // Handle errors
      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      // Success
      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Task Updated Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },

    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  new_project_created: {
    type: "webhook",
    hook_type: "per_event",
    id: "new_project_created",

    // ---------- UI LABELS ----------
    name: "New Project Created",
    title: "New Project Created",
    subtitle: "Triggers instantly when a new project is created in a workspace.",
    description: "Receives real-time events from Asana whenever a new project is created in the selected workspace.",
    help: "Asana sends an event when a new project is added. Useful for onboarding flows, syncing new projects, or provisioning resources automatically.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    // ---------- CONFIG FIELDS ----------
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);

        return [
          {
            name: "workspace_id",
            label: "Workspace",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    // ---------- SAMPLE ----------
    sample: async () => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:13:19.285Z",
            action: "added",
            resource: {
              gid: "1212302478413349",
              resource_type: "project",
            },
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
          },
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:13:19.285Z",
            action: "added",
            resource: {
              gid: "1212302478413349",
              resource_type: "project",
            },
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
          },
        ],
      };

      return flattenObject(sample);
    },

    // ---------- OUTPUT SCHEMA ----------
    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:13:19.285Z",
              action: "added",
              resource: {
                gid: "1212302478413349",
                resource_type: "project",
              },
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
            },
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:13:19.285Z",
              action: "added",
              resource: {
                gid: "1212302478413349",
                resource_type: "project",
              },
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
            },
          ],
        };

        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "new_project_created",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    // ---------- SUBSCRIBE ----------
    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to NEW PROJECT CREATED webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { workspace_id } = context.payload.config_fields;

      if (!workspace_id) {
        return {
          statusCode: 400,
          data: { error: "Workspace ID is required to create webhook." },
        };
      }

      // 🔥 Filter for NEW PROJECT CREATED
      const filters = [
        {
          resource_type: "project",
          action: "added",
        },
      ];

      const payload = {
        data: {
          resource: workspace_id, // Workspace-level subscription
          target: webhookEndpoint,
          filters,
        },
      };

      //  console.log("📨 Webhook Subscribe Body:", JSON.stringify(payload, null, 2));

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);

      // console.log("📬 Subscription Result:", result);

      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    // ---------- UNSUBSCRIBE ----------
    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Project Created Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    // ---------- NOTIFICATION ----------
    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },

    addEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  project_updated: {
    type: "webhook",
    hook_type: "per_event",
    id: "project_updated",

    name: "Project Updated",
    title: "Project Updated",
    subtitle: "Triggers instantly when a project is updated in a workspace.",
    description: "Receives real-time events whenever project is updated.",
    help: "Useful for syncing project details, auditing changes, updating external systems, or maintaining project directories.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,

    // ---------------- CONFIG FIELDS ----------------
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    // ---------------- SAMPLE ----------------
    sample: async () => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:20:28.256Z",
            action: "changed",
            resource: {
              gid: "1212235770007120",
              resource_type: "project",
            },
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            change: {
              field: "due_date",
              action: "changed",
            },
          },
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:20:28.256Z",
            action: "changed",
            resource: {
              gid: "1212235770007120",
              resource_type: "project",
            },
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            change: {
              field: "due_on",
              action: "changed",
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:20:28.256Z",
              action: "changed",
              resource: {
                gid: "1212235770007120",
                resource_type: "project",
              },
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              change: {
                field: "due_date",
                action: "changed",
              },
            },
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:20:28.256Z",
              action: "changed",
              resource: {
                gid: "1212235770007120",
                resource_type: "project",
              },
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              change: {
                field: "due_on",
                action: "changed",
              },
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "project_updated",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    // ---------------- SUBSCRIBE ----------------
    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to PROJECT UPDATED webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { workspace_id } = context.payload.config_fields;

      const filters = [
        {
          resource_type: "project",
          action: "changed",
        },
      ];

      const payload = {
        data: {
          resource: workspace_id,
          target: webhookEndpoint,
          filters,
        },
      };

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);

      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    // ---------------- UNSUBSCRIBE ----------------
    // ---------- UNSUBSCRIBE ----------
    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Project Updated Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    // ---------------- NOTIFICATION ----------------
    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },
    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  new_comment_added: {
    type: "webhook",
    hook_type: "per_event",
    id: "new_comment_added",

    // ---------- UI LABELS ----------
    name: "New Comment Added",
    title: "New Comment Added",
    subtitle: "Triggers instantly when a new comment is added to a task.",
    description:
      "Receives real-time events from Asana whenever someone adds a comment to a task inside the selected project or a specific task.",
    help: "Selecting a specific Task ID will track comments only for that task. Selecting a Project ID will track comments for all tasks inside that project.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,
    pick_lists: {
      getAllProject,
    },
    // ---------- CONFIG FIELDS ----------
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
          {
            name: "project_id",
            label: "Project ID",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
          {
            name: "task_id",
            label: "Task ID",
            type: "string",
            optional: true,
            help: "If provided, triggers only when this specific task receives a comment.",
          },
        ];
      },
    },

    // ---------- SAMPLE ----------
    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    sample: async () => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:28:06.730Z",
            action: "added",
            resource: {
              gid: "1212302478413362",
              resource_type: "story",
              resource_subtype: "comment_added",
            },
            parent: {
              gid: "1212302478413336",
              resource_type: "task",
              resource_subtype: "default_task",
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:28:06.730Z",
              action: "added",
              resource: {
                gid: "1212302478413362",
                resource_type: "story",
                resource_subtype: "comment_added",
              },
              parent: {
                gid: "1212302478413336",
                resource_type: "task",
                resource_subtype: "default_task",
              },
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "new_comment_added",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    // ---------- SUBSCRIBE ----------
    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to NEW COMMENT webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { project_id, task_id } = context.payload.config_fields;

      const resource = task_id || project_id;
      if (!resource) {
        return {
          statusCode: 400,
          data: { error: "Either Task ID or Project ID must be provided." },
        };
      }

      const filters = [
        {
          resource_type: "story",
          resource_subtype: "comment_added",
          action: "added",
        },
      ];

      const payload = {
        data: {
          resource,
          target: webhookEndpoint,
          filters,
        },
      };

      // console.log("📨 Webhook Subscribe Body:", JSON.stringify(payload, null, 2));

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);

      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    // ---------- UNSUBSCRIBE ----------
    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Comment Added Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    // ---------- NOTIFICATION ----------
    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },
    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  comment_updated: {
    type: "webhook",
    hook_type: "per_event",
    id: "comment_updated",

    name: "Comment Updated",
    title: "Comment Updated",
    subtitle: "Triggers instantly when a comment on a task is edited.",
    description:
      "Receives real-time events from Asana whenever a comment is edited on a task inside the selected project or a specific task.",
    help: "If you select a Task ID, only updates on that task’s comments are tracked. If you select a Project ID, updates on all comments inside the project are tracked.",

    display_priority: 1,
    has_config_fields: true,
    pick_lists: {
      getAllProject,
    },
    // ---------------- CONFIG FIELDS ----------------
    config_fields: {
      fields: async (context: AppContext) => {
        const workspaces = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace",
            control_type: "select",
            type: "string",
            pick_list: workspaces,
            optional: false,
          },
          {
            name: "project_id",
            label: "Project",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
          {
            name: "task_id",
            label: "Task",
            type: "string",
            help: "If provided, triggers only when this specific task receives a comment.",

            optional: true,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    // ---------------- SAMPLE ----------------
    sample: async () => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T12:52:46.653Z",
            action: "changed",
            resource: {
              gid: "1212302478413372",
              resource_type: "story",
              resource_subtype: "comment_added",
            },
            parent: {
              gid: "1212302478413336",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            change: {
              field: "text",
              action: "changed",
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T12:52:46.653Z",
              action: "changed",
              resource: {
                gid: "1212302478413372",
                resource_type: "story",
                resource_subtype: "comment_added",
              },
              parent: {
                gid: "1212302478413336",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              change: {
                field: "text",
                action: "changed",
              },
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "comment_updated",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    // ---------------- SUBSCRIBE ----------------
    webhook_subscribe: async (context: AppContext) => {
      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { task_id, project_id } = context.payload.config_fields;

      const resource = task_id || project_id;
      if (!resource) {
        return {
          statusCode: 400,
          data: { error: "Select either Task ID or Project ID." },
        };
      }

      const filters = [
        {
          resource_type: "story",
          // resource_subtype: "comment_changed",
          action: "changed",
        },
      ];

      const payload = {
        data: { resource, target: webhookEndpoint, filters },
      };

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);
      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    // ---------------- UNSUBSCRIBE ----------------
    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Comment Updated Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    // ---------- NOTIFICATION ----------
    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },
    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  new_attachment_added_to_task: {
    type: "webhook",
    hook_type: "per_event",
    id: "new_attachment_added_to_task",

    // ---------- UI LABELS ----------
    name: "New Attachment Added",
    title: "New Attachment Added",
    subtitle: "Triggers when a new file or attachment is added to a task.",
    description: "Receives real-time events from Asana whenever a file is attached",
    help: "Use this trigger when you want to react to new uploads such as images, PDFs, docs, etc.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,
    pick_lists: {
      getAllProject,
    },

    // ---------- CONFIG FIELDS ----------
    config_fields: {
      fields: async (context: AppContext): Promise<any> => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
          {
            name: "project_id",
            label: "Project",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    // ---------- SAMPLE ----------
    sample: async (): Promise<any> => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T13:08:24.064Z",
            action: "added",
            parent: {
              gid: "1212302478413340",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            resource: {
              gid: "1212302478413382",
              resource_type: "attachment",
              resource_subtype: "asana",
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T13:08:24.064Z",
              action: "added",
              parent: {
                gid: "1212302478413340",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              resource: {
                gid: "1212302478413382",
                resource_type: "attachment",
                resource_subtype: "asana",
              },
            },
          ],
        };

        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "new_attachment_added_to_task",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    // ---------- SUBSCRIBE ----------
    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to NEW ATTACHMENT webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { project_id } = context.payload.config_fields;

      if (!project_id) {
        return {
          statusCode: 400,
          data: { error: "Project ID is required to create webhook." },
        };
      }

      // Asana filter → attachment added only
      const filters = [
        {
          resource_type: "attachment",
          action: "added",
        },
      ];

      const payload = {
        data: {
          resource: project_id,
          target: webhookEndpoint,
          filters,
        },
      };

      //  console.log("📨 Webhook Subscribe Body:", JSON.stringify(payload, null, 2));

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);
      //console.log("📬 Subscription Result:", result);

      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    // ---------- UNSUBSCRIBE ----------
    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the New Attachment Added Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    // ---------- NOTIFICATION ----------
    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },

    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  task_assignee_changes: {
    type: "webhook",
    hook_type: "per_event",
    id: "task_assignee_changes",

    name: "Task Assignee Changes",
    title: "Task Assignee Changes",
    subtitle: "Triggers instantly when a task is assigned to a user.",
    description: "Receives real-time events from Asana when the assignee field of a task changes.",
    help: "Useful for assignment notifications, routing logic, or ensuring workload distribution.",

    display_priority: 1,
    batch: false,
    bulk: false,
    deprecated: false,
    has_config_fields: true,
    pick_lists: {
      getAllProject,
    },
    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
          {
            name: "project_id",
            label: "Project",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    sample: async () => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T13:17:14.132Z",
            action: "changed",
            change: {
              field: "assignee",
              action: "changed",
              new_value: {
                gid: "1209556095636627",
                resource_type: "user",
              },
            },
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            resource: {
              gid: "1212302478413336",
              resource_type: "task",
              resource_subtype: "default_task",
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T13:17:14.132Z",
              action: "changed",
              change: {
                field: "assignee",
                action: "changed",
                new_value: {
                  gid: "1209556095636627",
                  resource_type: "user",
                },
              },
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              resource: {
                gid: "1212302478413336",
                resource_type: "task",
                resource_subtype: "default_task",
              },
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "task_assigned_to_someone",
    webhook_response_type: "application/json",
    webhook_response_body: '{"status":"ok"}',
    webhook_response_headers: "Content-Type: application/json",
    webhook_response_status: 200,
    webhook_payload_type: "json",

    webhook_subscribe: async (context: AppContext) => {
      // console.log("📩 Subscribing to TASK ASSIGNED webhook");

      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { project_id } = context.payload.config_fields;

      const filters = [
        {
          resource_type: "task",
          action: "changed",
          fields: ["assignee"],
        },
      ];

      const payload = {
        data: {
          resource: project_id,
          target: webhookEndpoint,
          filters,
        },
      };

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);
      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Task Assignee Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },

    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },

    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
  task_complete_field_changes: {
    type: "webhook",
    hook_type: "per_event",
    id: "task_complete_field_changes",

    name: "Task Complete Field Change",
    title: "Task Completed",
    subtitle: "Triggers instantly when a task is marked as completed.",
    description: "Fires whenever a task's completion status changes.",
    help: "Useful for reporting, automation, and post-completion workflows.",

    display_priority: 1,
    batch: false,
    bulk: false,
    has_config_fields: true,
    pick_lists: {
      getAllProject,
    },

    config_fields: {
      fields: async (context: AppContext) => {
        const WorkspaceDropDown = await getAllWorkspaces(context);
        return [
          {
            name: "workspace_id",
            label: "Workspace",
            type: "string",
            control_type: "select",
            pick_list: WorkspaceDropDown,
            optional: false,
          },
          {
            name: "project_id",
            label: "Project",
            type: "string",
            control_type: "select",
            dependentTo: ["workspace_id"],
            function: "getAllProject",
            optional: false,
          },
        ];
      },
    },

    dedup: (record: any) => `${record?.gid}-${record?.timestamp}`,

    sample: async () => {
      const sample = {
        events: [
          {
            user: {
              gid: "1212065222454883",
              resource_type: "user",
            },
            created_at: "2025-12-04T13:22:01.710Z",
            action: "changed",
            change: {
              field: "completed",
              action: "changed",
            },
            parent: {
              gid: "1212302473173656",
              resource_type: "task",
              resource_subtype: "default_task",
            },
            resource: {
              gid: "1212302478413336",
              resource_type: "task",
              resource_subtype: "default_task",
            },
          },
        ],
      };
      return flattenObject(sample);
    },

    output_schema: {
      fields: async () => {
        const sample = {
          events: [
            {
              user: {
                gid: "1212065222454883",
                resource_type: "user",
              },
              created_at: "2025-12-04T13:22:01.710Z",
              action: "changed",
              change: {
                field: "completed",
                action: "changed",
              },
              parent: {
                gid: "1212302473173656",
                resource_type: "task",
                resource_subtype: "default_task",
              },
              resource: {
                gid: "1212302478413336",
                resource_type: "task",
                resource_subtype: "default_task",
              },
            },
          ],
        };
        return flattenAndGenerateSchema(sample);
      },
    },

    webhook_key: () => "task_completed",

    webhook_subscribe: async (context: AppContext) => {
      const webhookEndpoint = context.payload.data.webhookEndpoint;
      const { project_id } = context.payload.config_fields;

      const filters = [
        {
          resource_type: "task",
          action: "changed",
          fields: ["completed"],
        },
      ];

      const payload = {
        data: {
          resource: project_id,
          target: webhookEndpoint,
          filters,
        },
      };
      // console.log("📨 Webhook Subscribe Body:", JSON.stringify(payload, null, 2));

      const result: any = await makeAsanaRequest(context, "POST", "webhooks", payload);

      // console.log("📬 Subscription Result:", result);

      // Handle errors
      if (result.data?.error)
        return {
          statusCode: result.statusCode,
          data: { error: result.data.error },
        };

      // Success
      return {
        webhook_id: result.data.gid,
        webhook_url: webhookEndpoint,
      };
    },

    webhook_unsubscribe: async (context: any) => {
      const webhookId = context.payload.data.webhookSubscribeOutput.webhook_id;
      // console.log("Unsubscribe the Task Assignee Webhook");
      const result = await makeAsanaRequest(context, "DELETE", `webhooks/${webhookId}`);
      if (result.data?.errors || result.data?.error) {
        return result;
      }

      return {
        statusCode: result.statusCode,
        data: { status: "Success", message: "Unsubscribed SuccessFully" },
      };
    },
    webhook_notification: async function (
      context: AppContext,
      input: Field[],
      payload: any,
      headers: Record<string, string>,
      params: Record<string, string>,
      webhookSubscribeOutput: any
    ) {
      // context.logger.info("📥 Incoming webhook from Asana");

      const hookSecret = headers["x-hook-secret"];
      const signature = headers["x-hook-signature"];
      const webhookData = context.payload;

      // 1️⃣ Handle Asana handshake
      if (hookSecret) {
        // context.logger.info("🧩 Asana challenge received:", hookSecret);

        return {
          headers: { "X-Hook-Secret": hookSecret },
          type: "raw_challenge",
          body: "",
        };
      }

      // 2️⃣ Event delivery
      if (webhookData?.data?.events) {
        context.logger?.info("🎯 Asana event received", JSON.stringify(webhookData.data.events));
      }

      await context.fetch(context.engineEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webhookData),
      });

      return {
        data: {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookData),
        },
        statusCode: 200,
      };
    },
    addEvent: async () => {
      // Not allowed in Asana; no eventTypes to update
      return { note: "Asana does not support updating event types." };
    },

    removeEvent: async () => {
      return { note: "Asana does not support updating event types." };
    },

    webhook_refresh: async () => {
      throw new Error("Not implemented");
    },
  } as unknown as WebhookTrigger,
};
export const AsanaApp: App = {
  id: "asana-1.0.0",
  name: "Asana",
  description: "Asana is a work management platform for task management, projects, collaboration, and team planning.",
  version: "1.0.0",
  iconUrl: "https://asana.com/favicon.ico",
  category: ["Project Management", "Productivity"],
  appType: "App",
  tags: ["productivity"],
  visibility: "public",

  has_actions: true, // You will enable
  has_triggers: true, // You will enable
  has_custom_action: false,
  secure_tunnel: false,

  connection: {
    fields: [],

    // User-entered Client ID + Secret for their Asana OAuth App

    credentials: [
      {
        label: "Client ID",
        name: "client_id",
        pattern: {
          flags: "gm",
          message: "Invalid Client ID format",
          value: ".+",
        },
        placeholder: "Your Asana OAuth Client ID",
        type: "string",
        required: { message: "Client ID is required", value: true },
      },
      {
        label: "Client Secret",
        name: "client_secret",
        pattern: {
          flags: "gm",
          message: "Invalid Client Secret format",
          value: ".+",
        },
        placeholder: "Your Asana OAuth Client Secret",
        type: "string",
        required: { message: "Client Secret is required", value: true },
      },
    ],

    auth: {
      type: "oauth2",

      client_id: "",
      client_secret: "",

      authorization_url:
        "https://app.asana.com/-/oauth_authorize?client_id={{client_id}}&redirect_uri={{redirect_uri}}&response_type=code&scope=default",

      token_url: "https://app.asana.com/-/oauth_token",

      noopener: true,

      authorize: async function (context: AppContext) {
        // context.logger.info("Starting Asana OAuth Authorization");

        const params = new URLSearchParams({
          grant_type: "authorization_code",
          client_id: context.auth.client_id as string,
          client_secret: context.auth.client_secret as string,
          redirect_uri: context.auth.redirect_uri as string,
          code: context.auth.code as string,
        });

        const response = await context.fetch("https://app.asana.com/-/oauth_token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        });

        if (!response.ok) {
          const errorText = await response.text();
          context.logger.error(`Asana OAuth Failed: ${response.status} - ${errorText}`);
          throw new Error(`Token generation failed: ${errorText}`);
        }

        const data = await response.json();

        return {
          access_token: data.access_token,
          refresh_token: data.refresh_token,
          expires_at: data.expires_in - 300,
        };
      },

      refresh: async function (context: AppContext) {
        // context.logger.info("Refreshing Asana OAuth Token");

        const params = new URLSearchParams({
          grant_type: "refresh_token",
          client_id: context.auth.client_id as string,
          client_secret: context.auth.client_secret as string,
          refresh_token: context.auth.refresh_token as string,
        });

        const response = await context.fetch("https://app.asana.com/-/oauth_token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        });

        if (!response.ok) {
          const errorText = await response.text();
          context.logger.error(`Asana Refresh Failed: ${response.status} - ${errorText}`);
          throw new Error(`Token refresh failed: ${errorText}`);
        }

        const data = await response.json();

        return {
          access_token: data.access_token,
          refresh_token: data.refresh_token || context.auth.refresh_token, // Asana may not return new refresh_token
          expires_at: data.expires_in - 300,
        };
      },

      identity: async function (context: AppContext) {
        // context.logger.info("Fetching Asana User Identity");

        const resp = await context.fetch("https://app.asana.com/api/1.0/users/me", {
          headers: { Authorization: `Bearer ${context.auth.access_token}` },
        });

        const raw = await resp.json();

        if (!resp.ok) {
          throw new Error(raw.error || "Failed to fetch Asana identity");
        }

        const user = raw?.data;

        return {
          id: user.gid,
          name: user.name,
          email: user.email,
        };
      },
    },
  },

  actions: actionsMap,

  triggers: triggerMap,

  webhook_configurations: {
    webhook_verification_http_method: "POST",
  },

  object_definitions: {},
  pick_lists: {},
  methods: {
    test: async function (context: AppContext): Promise<boolean> {
      const response: any = await makeAsanaRequest(context, "GET", "workspaces");
      if (response?.data?.error || response?.data?.errors) {
        return false;
      }
      return true;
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
      const response: any = await makeAsanaRequest(context, "GET", "get");
      return { valid: !response.error };
    },
    pkce: function (): Promise<Record<string, unknown>> {
      throw new Error("PKCE not supported for this app");
    },
  },
  test: async (context: AppContext) => {
    const response: any = await makeAsanaRequest(context, "GET", "workspaces");
    // console.log("response",response)
    if (response?.data?.error || response?.data?.errors) {
      return false;
    }

    return true;
  },
  streams: {},
};

export default AsanaApp;

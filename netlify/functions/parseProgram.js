import { GoogleGenerativeAI } from '@google/generative-ai';

/**
 * Netlify Function: Proxy backend seguro para procesar programas informales con Gemini AI.
 * Protege la clave GEMINI_API_KEY en el servidor de Netlify sin exponerla en el cliente.
 */
export const handler = async (event) => {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  // Pre-flight CORS
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ success: false, error: 'Método no permitido. Se requiere POST.' })
    };
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
    if (!apiKey) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          success: false,
          error: 'Falta la clave GEMINI_API_KEY (o VITE_GEMINI_API_KEY). Configúrala en el archivo .env o en el panel de Netlify.'
        })
      };
    }

    const { rawText, registeredServers = [], rolesCatalog = [], attendingServers = [] } = JSON.parse(event.body || '{}');

    if (!rawText || typeof rawText !== 'string' || !rawText.trim()) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ success: false, error: 'El campo rawText es requerido y no puede estar vacío.' })
      };
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const prompt = buildExtractionPrompt(rawText, registeredServers, rolesCatalog, attendingServers);

    const primaryModel = (process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();
    const candidateModels = [...new Set([
      primaryModel,
      'gemini-3.8-flash-lite',
      'gemini-flash-latest'
    ])];

    let result = null;
    let lastError = null;
    let usedModel = primaryModel;

    console.time('gemini-parse');
    try {
      for (const modelName of candidateModels) {
        try {
          const model = genAI.getGenerativeModel({
            model: modelName,
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.1,
              maxOutputTokens: 3072
            }
          });
          result = await model.generateContent(prompt);
          usedModel = modelName;
          break;
        } catch (err) {
          lastError = err;
          const msg = err?.message || '';
          const isFallbackable = /503|429|404|Service Unavailable|high demand|overloaded|not found/i.test(msg);
          console.warn(`Modelo ${modelName} falló:`, msg);
          if (!isFallbackable) break;
        }
      }
    } finally {
      console.timeEnd('gemini-parse');
    }

    if (!result) {
      throw lastError || new Error('No se pudo generar respuesta con Gemini AI.');
    }

    console.log(`Programa procesado con modelo: ${usedModel}`);

    const responseText = result.response.text();
    
    // Limpiar posibles etiquetas de código markdown
    const cleanedJson = responseText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const parsedData = JSON.parse(cleanedJson);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        data: parsedData
      })
    };
  } catch (error) {
    console.error('Error en Netlify Function parseProgram:', error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        success: false,
        error: error.message || 'Error interno al procesar el texto con Gemini en Netlify.'
      })
    };
  }
};

/**
 * Diseña el prompt compacto con las variables dinámicas de servidores y roles
 */
function buildExtractionPrompt(rawText, registeredServers = [], rolesCatalog = [], attendingServers = []) {
  // Priorizar la lista filtrada de asistentes del Paso 1 si está disponible
  const serverSource = Array.isArray(attendingServers) && attendingServers.length > 0
    ? attendingServers
    : registeredServers;

  const simplifiedServers = (serverSource || [])
    .map(s => {
      if (typeof s === 'string') {
        const name = s.trim();
        return name ? { name } : null;
      }
      if (!s) return null;
      const entry = {};
      if (s.id !== undefined && s.id !== null && s.id !== '') entry.id = s.id;
      if (s.name) entry.name = s.name;
      return Object.keys(entry).length > 0 ? entry : null;
    })
    .filter(Boolean);

  const simplifiedRoles = (rolesCatalog || [])
    .map(r => (typeof r === 'string' ? r : r?.role))
    .filter(Boolean);

  return `Extrae datos del programa de jóvenes (Youngers ICC) en JSON válido.
Servidores:${JSON.stringify(simplifiedServers)}
Roles:${JSON.stringify(simplifiedRoles)}
Texto:
"""
${rawText}
"""
Reglas:
1. Agrupa cada bloque horario en "activities" (time, title, servers, responsible, description).
2. Haz fuzzy matching de nombres contra Servidores (con o sin '@'). En "servers" usa el id (o name si no está registrado).
3. Extrae tareas de RESPONSABILIDADES/Backstage en "serverAssignments" usando el rol más cercano de Roles.
4. Si hay predicador/mensaje, pon su nombre en "detectedPreacher".
5. Personas no encontradas en Servidores van en "unregisteredServers".
Devuelve SOLO JSON con esta forma:
{"activities":[{"time":"","title":"","servers":[""],"responsible":"","description":""}],"serverAssignments":[{"role":"","serverId":"","serverName":"","status":"Confirmado","duties":""}],"detectedPreacher":"","suggestedSchedules":{"prepTime":"6:00 pm – 8:00 pm","activityTime":"8:00 pm – 9:30 pm","teardownTime":"9:30 pm – 10:00 pm"},"unregisteredServers":[{"name":"","suggestedRole":"","suggestedDuties":"","detectedIn":""}]}`;
}

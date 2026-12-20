"""
🚀 MAIN RUNNER
Ponto de entrada do bot multi-entregador + Web Scanner
"""

import sys
import os
import threading
import uvicorn
import time
from pathlib import Path
from contextlib import asynccontextmanager

# Carrega variáveis do .env
try:
    from dotenv import load_dotenv
    load_dotenv()
    print("✅ Variáveis de ambiente carregadas do .env")
except ImportError:
    print("⚠️ python-dotenv não instalado. Variáveis do .env podem não ser lidas.")

# Adiciona diretório raiz ao path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# 🔧 Aplicar migrações do banco de dados antes de iniciar
def run_migrations():
    """Executa migrações do Alembic se necessário"""
    try:
        from alembic.config import Config
        from alembic import command
        
        alembic_cfg = Config("alembic.ini")
        print("🔄 Verificando migrações do banco...")
        command.upgrade(alembic_cfg, "head")
        print("✅ Banco de dados atualizado")
    except ImportError as e:
        print(f"⚠️ Alembic não disponível (migrations skipped): {e}")
    except Exception as e:
        print(f"⚠️ Erro ao executar migrações: {e}")

# Executa migrations primeiro
run_migrations()

from bot_multidelivery.services.web_scanner import scanner_app
from fastapi import FastAPI, Request, HTTPException, APIRouter
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException
import logging
from bot_multidelivery.routers.auth import SESSION_COOKIE_NAME, parse_session

# --- Gerenciamento de Vida do App (FastAPI + PWA + Web Push) ---
@asynccontextmanager
async def lifespan(app: FastAPI):
    """Controla inicialização e desligamento do sistema (100% PWA, sem Telegram)"""
    print("🚀 Iniciando BotEntregador PWA (API, WebApp, WebSocket e Web Push)...")
    yield
    print("🛑 Desligando sistema...")

# Reaplica lifespan ao app existente (definido em web_scanner.py)
scanner_app.router.lifespan_context = lifespan

# --- CORS GLOBAL PARA API E FRONTEND ---
ALLOWED_ORIGINS = [
    "https://entregas.henriquedejesus.dev",
    "http://localhost:5173",
    "http://localhost:8080",
]
scanner_app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@scanner_app.middleware("http")
async def require_auth_session(request: Request, call_next):
    path = request.url.path
    public = (
        path == "/api/ping"
        or path in (
            "/api/auth/login",
            "/api/auth/deliverer-login",
            "/api/auth/session",
            "/api/auth/logout",
            "/api/push/vapid-public-key",
        )
        or path.startswith("/api/deliverer/public-route/")
        or (
            path == "/api/deliverer/complete-stop"
            and bool(request.query_params.get("token"))
        )
    )
    if path.startswith("/api/") and not public:
        sess = parse_session(request.cookies.get(SESSION_COOKIE_NAME))
        if not sess:
            return JSONResponse(status_code=401, content={"detail": "Autenticação necessária"})

        if sess["role"] == "deliverer":
            deliverer_allowed = (
                path == "/api/auth/me"
                or path in (
                    "/api/deliverer/route",
                    "/api/deliverer/complete-stop",
                    "/api/deliverer/transfer-stop",
                    "/api/deliverer/config",
                    "/api/push/subscribe",
                    "/api/push/unsubscribe",
                    "/api/push/test",
                )
                or (path.startswith("/api/routes/") and (path.endswith("/start") or path.endswith("/finish")))
            )
            if not deliverer_allowed:
                return JSONResponse(status_code=403, content={"detail": "Acesso restrito a administradores"})

    return await call_next(request)

# Injeta Health Check e Routers Modulares
from bot_multidelivery.health import router as health_router
from bot_multidelivery.routers import admin, auth, session, logistic, romaneio, separation, deliverer, neighborhoods, analytics, history, map_realtime, push, solo_route

scanner_app.include_router(health_router)

api_router = APIRouter(prefix="/api")

@api_router.get("/ping")
async def ping():
    return {"status": "online", "version": "PWA v3.0", "timestamp": time.time()}


@api_router.get("/waze/go")
async def waze_go(request: Request, ll: str = "", q: str = "", addr: str = ""):
    """
    Redireciona (HTTP 302) direto para o app Waze via intent Android.
    Usado pela notificação da parada: como o redirecionamento acontece no servidor (mesma navegação
    aberta pelo clique na notificação), o Chrome permite abrir o app sem exigir um segundo toque.
    Se o Chrome bloquear, cai na página ponte /open-waze.html com o botão manual.
    """
    from urllib.parse import quote, urlencode

    # Sanitiza coordenadas (apenas números, vírgula, ponto e sinal)
    ll_clean = "".join(ch for ch in ll if ch in "0123456789.,-")
    query_part = f"ll={ll_clean}&navigate=yes" if ll_clean else f"q={quote(q)}&navigate=yes"

    bridge_params = {"ll": ll_clean} if ll_clean else {"q": q}
    if addr:
        bridge_params["addr"] = addr
    bridge_url = f"{request.url.scheme}://{request.url.netloc}/open-waze.html?{urlencode(bridge_params)}"
    # Atrás do Cloudflare o esquema interno pode vir como http; força https no domínio público
    if bridge_url.startswith("http://") and "localhost" not in bridge_url and "127.0.0.1" not in bridge_url:
        bridge_url = "https://" + bridge_url[len("http://"):]

    intent_url = (
        f"intent://www.waze.com/ul?{query_part}"
        "#Intent;scheme=https;package=com.waze;"
        "action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;"
        f"S.browser_fallback_url={quote(bridge_url, safe='')};end"
    )
    response = Response(status_code=302)
    response.headers["Location"] = intent_url
    response.headers["Cache-Control"] = "no-store"
    return response

api_router.include_router(admin.router)
api_router.include_router(auth.router)
api_router.include_router(session.router)
api_router.include_router(logistic.router)
api_router.include_router(romaneio.router)
api_router.include_router(separation.router)
api_router.include_router(deliverer.router)
api_router.include_router(neighborhoods.router)
api_router.include_router(analytics.router)
api_router.include_router(history.router)
api_router.include_router(map_realtime.router)
api_router.include_router(push.router)
api_router.include_router(solo_route.router)

scanner_app.include_router(api_router)
print("✅ Routers Modulares incluídos com sucesso.")

# Servir Frontend (SPA)
frontend_path = Path("webapp/dist")

# Arquivos que NUNCA podem ficar em cache (navegador nem Cloudflare), senão o celular
# continua rodando um Service Worker antigo mesmo após o deploy.
NO_CACHE_PATHS = {"/", "/index.html", "/service-worker.js", "/open-waze.html", "/manifest.json"}


@scanner_app.middleware("http")
async def no_cache_pwa_core_files(request: Request, call_next):
    response = await call_next(request)
    if request.url.path in NO_CACHE_PATHS:
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["CDN-Cache-Control"] = "no-store"
        response.headers["Cloudflare-CDN-Cache-Control"] = "no-store"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


if frontend_path.exists():
    print(f"✅ Servindo frontend estático de: {frontend_path}")
    scanner_app.mount("/", StaticFiles(directory=str(frontend_path), html=True), name="static")

    @scanner_app.get("/dashboard")
    async def dashboard_spa(request: Request):
        index_file = frontend_path / "index.html"
        return FileResponse(index_file)

    @scanner_app.exception_handler(StarletteHTTPException)
    async def spa_404_handler(request: Request, exc: StarletteHTTPException):
        if exc.status_code == 404 and not request.url.path.startswith('/api'):
            index_file = frontend_path / "index.html"
            if index_file.exists():
                return FileResponse(index_file)
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc.detail)})

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))
    print(f"🔥 Iniciando Servidor na porta {port}")
    uvicorn.run(scanner_app, host="0.0.0.0", port=port, log_level="info")

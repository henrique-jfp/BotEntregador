# Despachaí

> Plataforma PWA de inteligência logística e roteirização — modo solo (Rota Rápida), importação e divisão de romaneios em subrotas, execução direta pelo celular, acompanhamento em tempo real e inteligência geográfica por bairro.

[![Status](https://img.shields.io/badge/status-em%20produção-10B981)](https://entregas.henriquedejesus.dev)
[![Backend](https://img.shields.io/badge/backend-FastAPI-009688)](https://fastapi.tiangolo.com/)
[![Frontend](https://img.shields.io/badge/frontend-React%20%2B%20Vite%20PWA-61dafb)](https://react.dev/)
[![Banco](https://img.shields.io/badge/banco-PostgreSQL-336791)](https://www.postgresql.org/)
[![Deploy](https://img.shields.io/badge/deploy-pvserver%20%2B%20Cloudflare-F59E0B)](https://entregas.henriquedejesus.dev)

---

## Visão geral

O **Despachaí** funciona 100% como um **PWA instalável no celular e no desktop** com identidade visual **Radar Urbano** (alto contraste sob luz solar na rua e conforto em modo escuro), oferecendo dois fluxos principais totalmente integrados ao **Dashboard**, **Histórico Unificado** e **Cérebro Geográfico**:

### 1. Rota Rápida (Modo Solo — estilo Zeo / Circuit)
Ideal para montar e executar uma rota avulsa em segundos:
- Entrada de endereços por **voz (`pt-BR`)**, digitação com **autocomplete estilo Google Maps** (rua, número, bairro, CEP e coordenadas exatas), **GPS atual** ou **colagem em lote**.
- Escolha de veículo (**Bicicleta** via OSRM `routed-bike` ou **Carro** via OSRM `driving`) + otimização de sequência com **Google OR-Tools (TSP)**.
- Tela de execução com mapa interativo, **cronômetro real** (botão *Iniciar Rota*), atalhos diretos para **Waze / Google Maps**, marcação de **Entregue / Falhou** com motivo e avanço automático.
- Ao concluir o último pacote, abre o **Fechamento Financeiro** (*Valor recebido* e *Custo da rota*) antes de salvar no Histórico.

### 2. Romaneio & Roteirização (Automático ou Manual)
Ideal para romaneios grandes (Excel/Shopee, CSV, PDF com OCR ou lista colada) que precisam ser divididos em subrotas (`Rota 1, 2, 3, 4...`):
- **Sem obrigatoriedade de valor prévio** para roteirizar.
- **Nome personalizado da rota** (ex.: `Rota Shopee`), agrupando todas as subrotas sob a mesma rota-mãe no Histórico.
- **Roteirizador Automático** (divisão balanceada por K-Means + TSP) e **Roteirizador Manual / Modo Criativo** (filtros por bairro, rua, CEP, lado par/ímpar, raio em metros e pintura direta no mapa).
- **Execução direta pelo Admin:** cada subrota pode ser aberta e executada direto no painel no mesmo formato da Rota Rápida — delegar para outro entregador da equipe é totalmente opcional.
- Ao finalizar uma subrota ainda com outras abertas, ela fecha temporariamente (`Concluída ✓`) e você segue para a próxima. Quando **todos os pacotes de todas as subrotas** forem finalizados, abre o **Fechamento Financeiro** (*Valor recebido* e *Custo da rota*) e conclui a sessão automaticamente.

---

## Acesso em produção

- **Aplicação (PWA):** <https://entregas.henriquedejesus.dev>
- **Health check:** `https://entregas.henriquedejesus.dev/api/ping`
- **Repositório:** <https://github.com/henrique-jfp/BotEntregador>

---

## Modelo de acesso e notificações

### Administrador
Acesso via **usuário + senha (PBKDF2-SHA256)** com sessão via cookie `HttpOnly` e proteção contra força bruta por IP:
- **Dashboard:** visão geral com filtros **Hoje / Semana / Mês**, métricas reais acumuladas, **Top 5 Bairros (7 dias)** e **Últimas 3 Rotas**.
- **Rota Rápida:** criação, otimização e execução solo.
- **Romaneio (Análise / Manual):** importação, divisão em subrotas e execução direta ou delegação.
- **Separação:** conferência com scanner de código de barras (câmera ou leitor USB, com fila offline).
- **Cérebro Geográfico:** mapa interativo dos **18 bairros oficiais da Zona Sul do RJ**, combinando entregas de Romaneio e Rota Rápida.
- **Histórico Unificado:** todas as rotas (`⚡ Rápida` e `📦 Roteirizador`) em uma única lista cronológica, com busca, filtros, detalhamento por subrota e resumo financeiro (*Recebido*, *Custo*, *Líquido*).
- **Equipe:** cadastro de entregadores com telefone WhatsApp, PIN de acesso e link de rota.

### Entregador
- Login próprio no PWA com **Telefone + PIN** (sessão de 30 dias via cookie `HttpOnly`) ou acesso por **link público temporário** (`/public/deliverer/<token>`) compartilhado via WhatsApp.
- Suporte a **Web Push Notifications (VAPID)** diretamente no navegador/PWA instalado, sem depender de Telegram.
- Download opcional do romaneio em **Excel** e **PDF**.

---

## Arquitetura

```text
┌────────────────────────────────────┐
│ React / Vite PWA (CartoDB/Leaflet) │
│ Painel Admin + Rota Rápida + Push  │
└─────────────────┬──────────────────┘
                  │ HTTPS / WebSocket / Web Push
┌─────────────────▼──────────────────┐
│ FastAPI (Python 3.11+)             │
│ Auth, Otimização, APIs e Estáticos │
└────────┬─────────────────┬─────────┘
         │                 │
┌────────▼────────┐ ┌──────▼───────────────────┐
│ PostgreSQL      │ │ Serviços externos        │
│ sessions,       │ │ Geoapify / LocationIQ /  │
│ solo_routes,    │ │ Photon / OSRM / OR-Tools │
│ push_subs, etc. │ │ CartoDB Basemaps         │
└─────────────────┘ └──────────────────────────┘
```

Em produção, o serviço roda no servidor Ubuntu `pvserver` na porta `8080`, exposto via Cloudflare Tunnel em `entregas.henriquedejesus.dev`.

---

## Estrutura do projeto

```text
BotEntregador/
├── bot_multidelivery/
│   ├── routers/
│   │   ├── admin.py              # dashboard, equipe e funções administrativas
│   │   ├── analytics.py          # Cérebro Geográfico (18 bairros Zona Sul RJ)
│   │   ├── auth.py               # login Admin + Entregador (Telefone/PIN)
│   │   ├── deliverer.py          # visão do entregador, links públicos e exports
│   │   ├── history.py            # histórico unificado (Roteirizador + Rápida)
│   │   ├── logistic.py           # divisão, otimização e atribuição de rotas
│   │   ├── map_realtime.py       # mapa em tempo real e WebSocket
│   │   ├── push.py               # inscrições Web Push (VAPID)
│   │   ├── romaneio.py           # importação de Excel/CSV/PDF/texto
│   │   ├── separation.py         # scanner e separação de pacotes
│   │   ├── session.py            # sessões, renomear, execução direta e fechamento
│   │   └── solo_route.py         # Rota Rápida (autocomplete, bike/car, execução)
│   ├── services/                 # geocoding, solo_route_service, push_service, etc.
│   ├── parsers/                  # parsers de romaneios (Shopee, Excel, CSV, PDF)
│   ├── database.py               # modelos SQLAlchemy + migrações automáticas
│   ├── models.py                 # modelos de domínio
│   ├── persistence.py            # persistência de entregadores (PG/JSON)
│   ├── session.py                # gerenciamento de sessões e subrotas
│   └── session_persistence.py    # persistência de sessões (PG/JSON)
├── webapp/
│   ├── public/                   # manifest.json, service-worker.js, ícones PNG
│   ├── src/
│   │   ├── pages/                # SoloRouteView, HistoryView, AnalyticsPage, LoginPage...
│   │   ├── components/           # CreativeMode, SubrouteExecutor, RouteClosingModal, SoloRouteMap...
│   │   ├── lib/                  # mapTiles.js, pushNotifications.js, routePalette.js
│   │   ├── RouteAnalysisView.jsx # fluxo principal de Romaneio e Subrotas
│   │   ├── SeparationMode.jsx    # conferência com scanner
│   │   ├── TeamView.jsx          # gestão de equipe e PINs
│   │   └── App.jsx               # layout PWA, navegação e Dashboard
│   └── dist/                     # build de produção servido pelo FastAPI
├── docs/                         # ARCHITECTURE.md, MANUAL_DO_USUARIO.md, SEGURANCA.md, TROUBLESHOOTING.md
├── main_multidelivery.py         # entrada FastAPI
├── requirements.txt              # dependências Python
└── .env.example                  # modelo de variáveis de ambiente
```

---

## Desenvolvimento local

### Pré-requisitos
- Python 3.11+
- Node.js 20+
- PostgreSQL 15+ (ou fallback local em JSON para testes)

### Backend
```powershell
git clone https://github.com/henrique-jfp/BotEntregador.git
cd BotEntregador

python -m venv .venv
.venv\Scripts\Activate.ps1

python -m pip install --upgrade pip
pip install -r requirements.txt
python main_multidelivery.py
```

### Frontend
```powershell
cd webapp
npm install
npm run dev      # desenvolvimento (http://localhost:5173)
npm run build    # produção (gera webapp/dist)
```

---

## Configuração de ambiente

### Backend (`.env` na raiz — nunca versionar)
```env
DATABASE_URL=postgresql://usuario:senha@localhost:5432/botentregador
WEBAPP_URL=https://entregas.henriquedejesus.dev
PORT=8080
ENVIRONMENT=production
DEBUG=False
API_SECRET_KEY=chave-longa-aleatoria

# Autenticação Admin (use hash PBKDF2, nunca senha em texto puro)
ADMIN_USERNAME=seu_usuario
ADMIN_PASSWORD_HASH=pbkdf2_sha256$310000$salt$digest
AUTH_SESSION_SECRET=outra-chave-longa-aleatoria

# Web Push Notifications (VAPID)
VAPID_PUBLIC_KEY=chave-publica-vapid
VAPID_PRIVATE_KEY=chave-privada-vapid
VAPID_SUBJECT=mailto:seu-email@dominio.dev

# Geocoding e Roteamento
GEOAPIFY_API_KEY=chave-geoapify
LOCATIONIQ_API_KEY=chave-locationiq
# GOOGLE_API_KEY=chave-google
# ORS_API_KEY=chave-openrouteservice
ROUTE_STRATEGY=tsp
OSRM_METRIC=duration

# Região padrão
DEFAULT_CITY=Rio de Janeiro
DEFAULT_STATE=RJ
DEFAULT_COUNTRY=Brasil
FALLBACK_LAT=-22.9068
FALLBACK_LNG=-43.1729
```

### Frontend (`webapp/.env` — nunca versionar)
```env
VITE_CARTO_API_KEY=sua-chave-cartodb
```

---

## Operação em produção no `pvserver`

### Controle do serviço
```bash
sudo systemctl status botentregador
sudo systemctl restart botentregador
sudo journalctl -u botentregador -f
```

### Atualização manual
```bash
cd ~/BotEntregador
git pull
source venv/bin/activate
pip install -r requirements.txt
cd webapp && npm run build && cd ..
sudo systemctl restart botentregador
```

### Verificação de saúde
```bash
curl http://127.0.0.1:8080/api/ping
curl https://entregas.henriquedejesus.dev/api/ping
```

---

## Segurança e privacidade

- Nunca versione `.env`, `webapp/.env`, chaves VAPID ou credenciais.
- Em produção, mantenha `ENVIRONMENT=production`, `DEBUG=False` (desabilita `/docs`, `/redoc` e `/openapi.json`) e permissão `chmod 600 .env`.
- Use HTTPS (via Cloudflare Tunnel) para garantir cookies `Secure`/`HttpOnly`, geolocalização GPS e Web Push.
- Consulte [docs/SEGURANCA.md](docs/SEGURANCA.md) para boas práticas adicionais.

---

## Documentação complementar

- [Arquitetura](docs/ARCHITECTURE.md)
- [Manual do usuário](docs/MANUAL_DO_USUARIO.md)
- [Segurança](docs/SEGURANCA.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)

---

## Convenção de commits

Use mensagens de commit **em português**, seguindo Conventional Commits:

```text
feat(escopo): descreve a nova funcionalidade
fix(escopo): descreve a correção
docs(escopo): atualiza a documentação
```

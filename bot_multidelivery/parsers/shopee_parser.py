"""
Parser Excel da Shopee - Extrai entregas do romaneio oficial
"""
from typing import List, Dict
from dataclasses import dataclass
import openpyxl
import re
from bot_multidelivery.utils.address_normalizer import clean_display_address


def clean_destination_address(raw_address: str) -> str:
    """
    Limpa e padroniza endereço da Shopee usando o normalizador único do projeto,
    extraindo apenas 'Logradouro, Número' e padronizando abreviações (ex.: 'R.' -> 'Rua').

    Exemplos:
        "Rua Mena Barreto, 151, Portaria" -> "Rua Mena Barreto, 151"
        "R Bolívar, 7, Apt 201" -> "Rua Bolívar, 7"
        "Rua Principado de Mônaco, 37, Apt 501(guarita tb pode deixar" -> "Rua Principado de Mônaco, 37"
    """
    return clean_display_address(raw_address)


@dataclass
class ShopeeDelivery:
    """Entrega individual do romaneio Shopee"""
    tracking: str
    address: str
    bairro: str
    city: str
    latitude: float
    longitude: float
    stop: int
    customer_name: str = ""
    phone: str = ""


def parse_shopee_excel(file_obj) -> list:
    """
    Parse Excel da Shopee (formato DD-MM-YYYY Nome.xlsx)
    Extrai:
    - Tracking code
    - Endereço completo
    - Lat/Lon (embutidos na planilha)
    - STOP (agrupamento de mesmo prédio)
    Returns:
        Lista de dicts com: id, address, lat, lon, stop
    """
    import logging
    logger = logging.getLogger("bot_multidelivery.parsers.shopee_parser")
    try:
        wb = openpyxl.load_workbook(file_obj)
        try:
            ws = wb.active
            headers = {}
            header_row = None
            for row in range(1, min(5, ws.max_row + 1)):
                for col in range(1, ws.max_column + 1):
                    cell_value = ws.cell(row, col).value
                    if cell_value and isinstance(cell_value, str):
                        cell_lower = cell_value.lower().strip()
                        if any(x in cell_lower for x in ['spx tn', 'spx_tn', 'tracking', 'código', 'at id', 'atid']):
                            headers['tracking'] = col
                            header_row = row
                        elif any(x in cell_lower for x in ['destination', 'endereço', 'endereco', 'address']):
                            headers['address'] = col
                            if header_row is None:
                                header_row = row
                        elif any(x in cell_lower for x in ['rua', 'street']):
                            headers['street'] = col
                            if header_row is None:
                                header_row = row
                        elif any(x in cell_lower for x in ['bairro', 'distrito', 'district', 'neighborhood', 'neighbour']):
                            headers['bairro'] = col
                            if header_row is None:
                                header_row = row
                        elif any(x in cell_lower for x in ['zipcode', 'postal', 'cep']):
                            headers['cep'] = col
                            if header_row is None:
                                header_row = row
                        elif 'city' in cell_lower or 'cidade' in cell_lower:
                            headers['city'] = col
                        elif 'latitude' in cell_lower or (cell_lower == 'lat'):
                            headers['lat'] = col
                        elif 'longitude' in cell_lower or (cell_lower in ['lng', 'lon', 'long']):
                            headers['lon'] = col
                        elif any(x in cell_lower for x in ['stop', 'parada', 'sequence']):
                            headers['stop'] = col
                        elif any(x in cell_lower for x in ['nome', 'cliente', 'customer', 'name']):
                            headers['customer'] = col
                        elif any(x in cell_lower for x in ['telefone', 'phone', 'tel']):
                            headers['phone'] = col
            if not header_row:
                logger.warning("Shopee: Cabeçalhos não encontrados. Formato inválido.")
                raise ValueError("Cabeçalhos não encontrados. Formato inválido.")
            if 'tracking' not in headers and 'address' not in headers and 'street' not in headers:
                logger.warning("Shopee: Não encontrei coluna de Tracking (SPX TN), Endereço (Destination) ou Rua.")
                raise ValueError("Não encontrei coluna de Tracking (SPX TN), Endereço (Destination) ou Rua.")
            addresses = []
            stop_counter = 1
            for row in range(header_row + 1, ws.max_row + 1):
                tracking = None
                if 'tracking' in headers:
                    tracking_cell = ws.cell(row, headers['tracking'])
                    if tracking_cell.value:
                        tracking = str(tracking_cell.value).strip()
                address = ""
                if 'address' in headers:
                    addr_cell = ws.cell(row, headers['address'])
                    if addr_cell.value:
                        address = str(addr_cell.value).strip()
                if not address and 'street' in headers:
                    street_cell = ws.cell(row, headers['street'])
                    street_val = str(street_cell.value or '').strip()
                    bairro_val = ""
                    if 'bairro' in headers:
                        bairro_cell = ws.cell(row, headers['bairro'])
                        bairro_val = str(bairro_cell.value or '').strip()
                    if street_val:
                        address = street_val if not bairro_val else f"{street_val}, {bairro_val}"
                if not tracking and not address:
                    logger.info(f"Shopee: Linha {row} ignorada (sem tracking e sem endereço)")
                    continue
                if not tracking:
                    tracking = f"PKG{row:04d}"
                bairro = ""
                if 'bairro' in headers:
                    bairro_cell = ws.cell(row, headers['bairro'])
                    if bairro_cell.value:
                        bairro = str(bairro_cell.value).strip()
                city = ""
                if 'city' in headers:
                    city_cell = ws.cell(row, headers['city'])
                    if city_cell.value:
                        city = str(city_cell.value).strip()
                lat = None
                lon = None
                if 'lat' in headers:
                    lat_cell = ws.cell(row, headers['lat']).value
                    if lat_cell:
                        try:
                            lat_str = str(lat_cell).strip().replace(',', '.')
                            lat = float(lat_str)
                        except:
                            logger.info(f"Shopee: Linha {row} latitude inválida: {lat_cell}")
                if 'lon' in headers:
                    lon_cell = ws.cell(row, headers['lon']).value
                    if lon_cell:
                        try:
                            lon_str = str(lon_cell).strip().replace(',', '.')
                            lon = float(lon_str)
                        except:
                            logger.info(f"Shopee: Linha {row} longitude inválida: {lon_cell}")
                stop = stop_counter
                if 'stop' in headers:
                    stop_cell = ws.cell(row, headers['stop']).value
                    if stop_cell:
                        try:
                            stop = int(stop_cell)
                        except:
                            logger.info(f"Shopee: Linha {row} stop inválido: {stop_cell}")
                customer = ""
                if 'customer' in headers:
                    customer = str(ws.cell(row, headers['customer']).value or '').strip()
                phone = ""
                if 'phone' in headers:
                    phone = str(ws.cell(row, headers['phone']).value or '').strip()
                cep = ""
                if 'cep' in headers:
                    cep_cell = ws.cell(row, headers['cep'])
                    if cep_cell.value:
                        cep = str(cep_cell.value).strip()

                if address:
                    cleaned_address = clean_destination_address(address)
                    addresses.append({
                        'id': tracking,
                        'address': cleaned_address,
                        'raw_address': address,
                        'lat': lat,
                        'lon': lon,
                        'stop': stop,
                        'bairro': bairro,
                        'city': city,
                        'customer': customer,
                        'phone': phone,
                        'cep': cep,
                        'tracking': tracking
                    })
                    logger.info(f"Shopee: Linha {row} importada - id={tracking}, endereço={cleaned_address}")
                    stop_counter += 1
            logger.info(f"Shopee: Total de endereços importados: {len(addresses)}")
            return addresses
        finally:
            wb.close()
    except Exception as e:
        logger.error(f"Shopee: Erro ao parsear Excel: {str(e)}")
        raise Exception(f"Erro ao parsear Excel Shopee: {str(e)}")

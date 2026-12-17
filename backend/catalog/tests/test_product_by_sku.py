"""Коротке посилання за артикулом: /products/by-sku/{sku} → id і slug картки."""

import pytest
from django.test import Client

from catalog.enums import Availability
from catalog.models import Category, Product

pytestmark = pytest.mark.django_db


@pytest.fixture
def cat():
    c = Category(external_id="1", name="Пральні", slug="pralni")
    c.save()
    return c


def make(cat, sku, **kw):
    return Product.objects.create(
        sku=sku,
        name=f"Товар {sku}",
        slug=f"tovar-{sku}",
        category=cat,
        price=100,
        base_price=100,
        **kw,
    )


def get(sku):
    return Client().get(f"/api/v1/products/by-sku/{sku}")


def test_finds_product_by_sku(cat):
    p = make(cat, "2400845")
    r = get("2400845")
    assert r.status_code == 200
    assert r.json() == {"id": p.pk, "sku": "2400845", "slug": "tovar-2400845"}


def test_out_of_stock_product_is_still_found(cat):
    """Пошук такі товари ховає, а картка для них існує — посилання не має вести в нікуди."""
    p = make(cat, "2400031", availability=Availability.OUT_OF_STOCK)
    assert get("2400031").json()["id"] == p.pk


def test_hidden_and_deleted_are_404(cat):
    make(cat, "1", is_active=False)
    make(cat, "2", is_deleted=True)
    assert get("1").status_code == 404
    assert get("2").status_code == 404
    assert get("nope").status_code == 404


def test_search_by_exact_sku_shows_out_of_stock_product(cat):
    """Пошук за точним артикулом показує товар і без наявності; пошук за словами — ні."""
    p = make(cat, "2400031", availability=Availability.OUT_OF_STOCK)
    r = Client().get("/api/v1/search", {"q": "2400031"}).json()
    assert [i["id"] for i in r["items"]] == [p.pk]


def test_search_by_exact_sku_ignores_hidden(cat):
    make(cat, "2400032", is_active=False)
    r = Client().get("/api/v1/search", {"q": "2400032"}).json()
    assert r["total"] == 0

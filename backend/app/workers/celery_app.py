from celery import Celery
from app.config import get_settings

settings = get_settings()

celery_app = Celery(
    "cicd_saas_workers",
    broker=settings.CELERY_BROKER_URL,
    backend=settings.CELERY_RESULT_BACKEND,
    include=[
        "app.workers.provisioning_worker",
        "app.workers.pipeline_worker",
        "app.workers.webhook_worker",
    ],
)

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    task_routes={
        "app.workers.provisioning_worker.*": {"queue": "provisioning"},
        "app.workers.pipeline_worker.*": {"queue": "pipelines"},
        "app.workers.webhook_worker.*": {"queue": "webhooks"},
    },
)

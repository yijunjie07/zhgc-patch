.class Lcom/zhgc/patch/ZhgcBridge$4;
.super Ljava/lang/Object;
.source "ZhgcBridge.java"

# interfaces
.implements Ljava/lang/Runnable;


# annotations
.annotation system Ldalvik/annotation/EnclosingMethod;
    value = Lcom/zhgc/patch/ZhgcBridge;->lockScroll(Z)V
.end annotation

.annotation system Ldalvik/annotation/InnerClass;
    accessFlags = 0x0
    name = null
.end annotation


# instance fields
.field final synthetic this$0:Lcom/zhgc/patch/ZhgcBridge;

.field final synthetic val$on:Z


# direct methods
.method constructor <init>(Lcom/zhgc/patch/ZhgcBridge;Z)V
    .locals 0
    .annotation system Ldalvik/annotation/MethodParameters;
        accessFlags = {
            0x8010,
            0x1010
        }
        names = {
            null,
            null
        }
    .end annotation

    .annotation system Ldalvik/annotation/Signature;
        value = {
            "()V"
        }
    .end annotation

    .line 113
    iput-boolean p2, p0, Lcom/zhgc/patch/ZhgcBridge$4;->val$on:Z

    iput-object p1, p0, Lcom/zhgc/patch/ZhgcBridge$4;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-direct {p0}, Ljava/lang/Object;-><init>()V

    return-void
.end method


# virtual methods
.method public run()V
    .locals 2

    .line 116
    iget-boolean v0, p0, Lcom/zhgc/patch/ZhgcBridge$4;->val$on:Z

    .line 119
    iget-object v1, p0, Lcom/zhgc/patch/ZhgcBridge$4;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    if-eqz v0, :cond_0

    .line 117
    invoke-static {v1}, Lcom/zhgc/patch/ZhgcBridge;->access$200(Lcom/zhgc/patch/ZhgcBridge;)V

    return-void

    .line 119
    :cond_0
    invoke-virtual {v1}, Lcom/zhgc/patch/ZhgcBridge;->stopIme()V

    return-void
.end method

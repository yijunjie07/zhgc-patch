.class public final Lcom/zhgc/patch/ZhgcBridge;
.super Ljava/lang/Object;
.source "ZhgcBridge.java"


# static fields
.field public static final NAME:Ljava/lang/String; = "zhgcNative"


# instance fields
.field private imePoll:Ljava/lang/Runnable;

.field private volatile lock:Z

.field private savedMode:I

.field private final view:Landroid/webkit/WebView;


# direct methods
.method private constructor <init>(Landroid/webkit/WebView;)V
    .locals 1

    .line 41
    invoke-direct {p0}, Ljava/lang/Object;-><init>()V

    const/4 v0, -0x1

    .line 38
    iput v0, p0, Lcom/zhgc/patch/ZhgcBridge;->savedMode:I

    .line 42
    iput-object p1, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    return-void
.end method

.method static synthetic access$000(Lcom/zhgc/patch/ZhgcBridge;)Z
    .locals 0

    .line 34
    iget-boolean p0, p0, Lcom/zhgc/patch/ZhgcBridge;->lock:Z

    return p0
.end method

.method static synthetic access$002(Lcom/zhgc/patch/ZhgcBridge;Z)Z
    .locals 0

    .line 34
    iput-boolean p1, p0, Lcom/zhgc/patch/ZhgcBridge;->lock:Z

    return p1
.end method

.method static synthetic access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;
    .locals 0

    .line 34
    iget-object p0, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    return-object p0
.end method

.method static synthetic access$200(Lcom/zhgc/patch/ZhgcBridge;)V
    .locals 0

    .line 34
    invoke-direct {p0}, Lcom/zhgc/patch/ZhgcBridge;->startIme()V

    return-void
.end method

.method static synthetic access$300(Lcom/zhgc/patch/ZhgcBridge;)Ljava/lang/Runnable;
    .locals 0

    .line 34
    iget-object p0, p0, Lcom/zhgc/patch/ZhgcBridge;->imePoll:Ljava/lang/Runnable;

    return-object p0
.end method

.method static synthetic access$400(Lcom/zhgc/patch/ZhgcBridge;Landroid/view/Window;)V
    .locals 0

    .line 34
    invoke-direct {p0, p1}, Lcom/zhgc/patch/ZhgcBridge;->applyNothing(Landroid/view/Window;)V

    return-void
.end method

.method private activity()Landroid/app/Activity;
    .locals 4

    .line 126
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    invoke-virtual {v0}, Landroid/webkit/WebView;->getContext()Landroid/content/Context;

    move-result-object v0

    const/4 v1, 0x0

    :goto_0
    const/16 v2, 0xa

    const/4 v3, 0x0

    if-ge v1, v2, :cond_2

    if-eqz v0, :cond_2

    .line 128
    instance-of v2, v0, Landroid/app/Activity;

    if-eqz v2, :cond_0

    .line 129
    check-cast v0, Landroid/app/Activity;

    return-object v0

    .line 131
    :cond_0
    instance-of v2, v0, Landroid/content/ContextWrapper;

    if-eqz v2, :cond_1

    check-cast v0, Landroid/content/ContextWrapper;

    invoke-virtual {v0}, Landroid/content/ContextWrapper;->getBaseContext()Landroid/content/Context;

    move-result-object v0

    goto :goto_1

    :cond_1
    move-object v0, v3

    :goto_1
    add-int/lit8 v1, v1, 0x1

    goto :goto_0

    :cond_2
    return-object v3
.end method

.method private applyNothing(Landroid/view/Window;)V
    .locals 2

    .line 167
    invoke-virtual {p1}, Landroid/view/Window;->getAttributes()Landroid/view/WindowManager$LayoutParams;

    move-result-object v0

    iget v0, v0, Landroid/view/WindowManager$LayoutParams;->softInputMode:I

    and-int/lit16 v1, v0, -0xf1

    or-int/lit8 v1, v1, 0x30

    if-eq v0, v1, :cond_0

    .line 170
    invoke-virtual {p1, v1}, Landroid/view/Window;->setSoftInputMode(I)V

    :cond_0
    return-void
.end method

.method public static attach(Landroid/webkit/WebView;)V
    .locals 2

    if-eqz p0, :cond_0

    .line 48
    :try_start_0
    new-instance v0, Lcom/zhgc/patch/ZhgcBridge;

    invoke-direct {v0, p0}, Lcom/zhgc/patch/ZhgcBridge;-><init>(Landroid/webkit/WebView;)V

    .line 49
    const-string v1, "zhgcNative"

    invoke-virtual {p0, v0, v1}, Landroid/webkit/WebView;->addJavascriptInterface(Ljava/lang/Object;Ljava/lang/String;)V

    .line 51
    new-instance v1, Lcom/zhgc/patch/ZhgcBridge$1;

    invoke-direct {v1, v0}, Lcom/zhgc/patch/ZhgcBridge$1;-><init>(Lcom/zhgc/patch/ZhgcBridge;)V

    invoke-virtual {p0, v1}, Landroid/webkit/WebView;->addOnAttachStateChangeListener(Landroid/view/View$OnAttachStateChangeListener;)V

    .line 62
    new-instance v1, Lcom/zhgc/patch/ZhgcBridge$2;

    invoke-direct {v1, v0}, Lcom/zhgc/patch/ZhgcBridge$2;-><init>(Lcom/zhgc/patch/ZhgcBridge;)V

    invoke-virtual {p0, v1}, Landroid/webkit/WebView;->setOnTouchListener(Landroid/view/View$OnTouchListener;)V
    :try_end_0
    .catchall {:try_start_0 .. :try_end_0} :catchall_0

    :catchall_0
    :cond_0
    return-void
.end method

.method private startIme()V
    .locals 2

    .line 139
    :try_start_0
    invoke-direct {p0}, Lcom/zhgc/patch/ZhgcBridge;->activity()Landroid/app/Activity;

    move-result-object v0

    if-nez v0, :cond_0

    goto :goto_0

    .line 143
    :cond_0
    invoke-virtual {v0}, Landroid/app/Activity;->getWindow()Landroid/view/Window;

    move-result-object v0

    .line 144
    iget v1, p0, Lcom/zhgc/patch/ZhgcBridge;->savedMode:I

    if-gez v1, :cond_1

    .line 145
    invoke-virtual {v0}, Landroid/view/Window;->getAttributes()Landroid/view/WindowManager$LayoutParams;

    move-result-object v1

    iget v1, v1, Landroid/view/WindowManager$LayoutParams;->softInputMode:I

    iput v1, p0, Lcom/zhgc/patch/ZhgcBridge;->savedMode:I

    .line 147
    :cond_1
    invoke-direct {p0, v0}, Lcom/zhgc/patch/ZhgcBridge;->applyNothing(Landroid/view/Window;)V

    .line 148
    iget-object v1, p0, Lcom/zhgc/patch/ZhgcBridge;->imePoll:Ljava/lang/Runnable;

    if-nez v1, :cond_2

    .line 149
    new-instance v1, Lcom/zhgc/patch/ZhgcBridge$5;

    invoke-direct {v1, p0, v0}, Lcom/zhgc/patch/ZhgcBridge$5;-><init>(Lcom/zhgc/patch/ZhgcBridge;Landroid/view/Window;)V

    iput-object v1, p0, Lcom/zhgc/patch/ZhgcBridge;->imePoll:Ljava/lang/Runnable;

    .line 159
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    invoke-virtual {v0, v1}, Landroid/webkit/WebView;->post(Ljava/lang/Runnable;)Z
    :try_end_0
    .catchall {:try_start_0 .. :try_end_0} :catchall_0

    :catchall_0
    :cond_2
    :goto_0
    return-void
.end method


# virtual methods
.method public haptic(Ljava/lang/String;)V
    .locals 2
    .annotation runtime Landroid/webkit/JavascriptInterface;
    .end annotation

    .line 86
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    new-instance v1, Lcom/zhgc/patch/ZhgcBridge$3;

    invoke-direct {v1, p0, p1}, Lcom/zhgc/patch/ZhgcBridge$3;-><init>(Lcom/zhgc/patch/ZhgcBridge;Ljava/lang/String;)V

    invoke-virtual {v0, v1}, Landroid/webkit/WebView;->post(Ljava/lang/Runnable;)Z

    return-void
.end method

.method public keyboard(Z)V
    .locals 2
    .annotation runtime Landroid/webkit/JavascriptInterface;
    .end annotation

    .line 190
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    new-instance v1, Lcom/zhgc/patch/ZhgcBridge$6;

    invoke-direct {v1, p0, p1}, Lcom/zhgc/patch/ZhgcBridge$6;-><init>(Lcom/zhgc/patch/ZhgcBridge;Z)V

    invoke-virtual {v0, v1}, Landroid/webkit/WebView;->post(Ljava/lang/Runnable;)Z

    return-void
.end method

.method public lockScroll(Z)V
    .locals 2
    .annotation runtime Landroid/webkit/JavascriptInterface;
    .end annotation

    .line 112
    iput-boolean p1, p0, Lcom/zhgc/patch/ZhgcBridge;->lock:Z

    .line 113
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge;->view:Landroid/webkit/WebView;

    new-instance v1, Lcom/zhgc/patch/ZhgcBridge$4;

    invoke-direct {v1, p0, p1}, Lcom/zhgc/patch/ZhgcBridge$4;-><init>(Lcom/zhgc/patch/ZhgcBridge;Z)V

    invoke-virtual {v0, v1}, Landroid/webkit/WebView;->post(Ljava/lang/Runnable;)Z

    return-void
.end method

.method stopIme()V
    .locals 2

    const/4 v0, 0x0

    .line 176
    :try_start_0
    iput-object v0, p0, Lcom/zhgc/patch/ZhgcBridge;->imePoll:Ljava/lang/Runnable;

    .line 177
    invoke-direct {p0}, Lcom/zhgc/patch/ZhgcBridge;->activity()Landroid/app/Activity;

    move-result-object v0

    if-eqz v0, :cond_0

    .line 178
    iget v1, p0, Lcom/zhgc/patch/ZhgcBridge;->savedMode:I

    if-ltz v1, :cond_0

    .line 179
    invoke-virtual {v0}, Landroid/app/Activity;->getWindow()Landroid/view/Window;

    move-result-object v0

    iget v1, p0, Lcom/zhgc/patch/ZhgcBridge;->savedMode:I

    invoke-virtual {v0, v1}, Landroid/view/Window;->setSoftInputMode(I)V

    :cond_0
    const/4 v0, -0x1

    .line 181
    iput v0, p0, Lcom/zhgc/patch/ZhgcBridge;->savedMode:I
    :try_end_0
    .catchall {:try_start_0 .. :try_end_0} :catchall_0

    :catchall_0
    return-void
.end method

.method public version()I
    .locals 1
    .annotation runtime Landroid/webkit/JavascriptInterface;
    .end annotation

    const/4 v0, 0x3

    return v0
.end method

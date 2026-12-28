// Node-API only owns the handle and UTF-8 buffers. Protocol decisions, ticket
// lifetimes and message creation belong to the shared MaiChat C++ library.
#include <node_api.h>
#include <atomic>
#include <memory>
#include <utility>
#include <string>
#include "MaiIM.h"

namespace {
using Client = std::unique_ptr<MaiIMClient, decltype(&maiim_destroy)>;
constexpr napi_type_tag kTag = {0x7585ab84def34739ULL, 0xa6ccc68036547325ULL};

napi_value Fail(napi_env env) {
  napi_throw_error(env, nullptr, "Invalid MaiIM call or closed client");
  return nullptr;
}

bool Read(napi_env env, napi_value value, std::string* text) {
  size_t size = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok ||
      size == 0 || size > 2 * 1024 * 1024) return false;
  text->resize(size + 1);
  if (napi_get_value_string_utf8(env, value, text->data(), text->size(), &size) != napi_ok)
    return false;
  text->resize(size);
  return text->find('\0') == std::string::npos;
}

void Finalize(napi_env, void* data, void*) { delete static_cast<Client*>(data); }

napi_value Create(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg, handle;
  std::string config;
  if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok ||
      argc != 1 || !Read(env, arg, &config)) return Fail(env);
  auto client = std::make_unique<Client>(maiim_create(config.c_str()), maiim_destroy);
  if (!*client || napi_create_object(env, &handle) != napi_ok ||
      napi_type_tag_object(env, handle, &kTag) != napi_ok ||
      napi_wrap(env, handle, client.get(), Finalize, nullptr, nullptr) != napi_ok) return Fail(env);
  client.release();
  return handle;
}

Client* Unwrap(napi_env env, napi_value handle) {
  bool matches = false;
  void* data = nullptr;
  if (napi_check_object_type_tag(env, handle, &kTag, &matches) != napi_ok || !matches ||
      napi_unwrap(env, handle, &data) != napi_ok) return nullptr;
  return static_cast<Client*>(data);
}

napi_value Call(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2], result;
  std::string request;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok ||
      argc != 2 || !Read(env, args[1], &request)) return Fail(env);
  auto* client = Unwrap(env, args[0]);
  if (!client || !*client) return Fail(env);
  std::unique_ptr<char, decltype(&maiim_free)> reply(
      maiim_call(client->get(), request.c_str()), maiim_free);
  if (!reply || napi_create_string_utf8(env, reply.get(), NAPI_AUTO_LENGTH, &result) != napi_ok)
    return Fail(env);
  return result;
}

napi_value Close(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg, result;
  if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok || argc != 1)
    return Fail(env);
  auto* client = Unwrap(env, arg);
  if (!client) return Fail(env);
  // Keep the empty wrapper until GC so a second close cannot double-free.
  client->reset();
  napi_get_undefined(env, &result);
  return result;
}

// The Session SDK owns a transport thread. Copy its borrowed event bytes and
// never access JS there. The TSFN remains valid until Stop joins that thread.
constexpr napi_type_tag kSessionTag = {0x02b8bb8bb35a4c22ULL, 0x8169d5155c9701d1ULL};
// Keep a stalled JS loop from buffering arbitrary amounts of data. Once
// saturated, queue a single local reset instead of losing a wake silently.
// Queued events can outlive the session, so they own the counter as well.
using QueueDepth = std::shared_ptr<std::atomic<unsigned>>;
struct Event {
  explicit Event(QueueDepth pending) : depth(std::move(pending)) {}
  ~Event() { --*depth; }
  QueueDepth depth;
  int type;
  std::string bytes;
};
struct Session {
  MaiIMSessionHandle* socket = nullptr;
  napi_threadsafe_function sink = nullptr;
  napi_async_work shutdown = nullptr;
  std::atomic<bool> closing{false};
  QueueDepth depth = std::make_shared<std::atomic<unsigned>>(0);

  void Stop() {
    closing.store(true);
    if (!socket) return;
    maiimSessionStop(socket);
    maiimSessionDestroy(socket);
    socket = nullptr;
  }
  ~Session() {
    Stop();
    if (sink) napi_release_threadsafe_function(sink, napi_tsfn_abort);
  }
};
using Socket = std::unique_ptr<Session>;

void Emit(void* opaque, int type, const char* data, size_t length) {
  auto* s = static_cast<Session*>(opaque);
  if (s->closing.load()) return;
  // Never send arbitrary TLS diagnostics or request URLs into JS.
  auto event = std::make_unique<Event>(s->depth);
  if (++*event->depth > 128 || length > 1024 * 1024) {
    s->closing.store(true);
    type = 5;
  }
  event->type = type;
  if (type == 3 && data) event->bytes.assign(data, length);
  const auto status = napi_call_threadsafe_function(s->sink, event.get(), napi_tsfn_nonblocking);
  if (status == napi_ok) event.release();
  if (status == napi_closing) s->closing.store(true);
}
void Deliver(napi_env env, napi_value callback, void*, void* payload) {
  std::unique_ptr<Event> event(static_cast<Event*>(payload));
  if (!env || !callback) return;  // aborted TSFN queue
  napi_value receiver, args[2];
  if (napi_get_undefined(env, &receiver) != napi_ok ||
      napi_create_int32(env, event->type, &args[0]) != napi_ok ||
      napi_create_string_utf8(env, event->bytes.data(), event->bytes.size(), &args[1]) != napi_ok) return;
  napi_call_function(env, receiver, callback, 2, args, nullptr);
}

void CleanupSocket(void* data) {
  static_cast<Socket*>(data)->reset();
}
void FinalizeSocket(napi_env env, void* data, void*) {
  auto* holder = static_cast<Socket*>(data);
  if (*holder) napi_remove_env_cleanup_hook(env, CleanupSocket, holder);
  delete holder;
}
Socket* SocketFrom(napi_env env, napi_value handle) {
  bool valid = false;
  void* ptr = nullptr;
  if (napi_check_object_type_tag(env, handle, &kSessionTag, &valid) != napi_ok || !valid ||
      napi_unwrap(env, handle, &ptr) != napi_ok) return nullptr;
  return static_cast<Socket*>(ptr);
}
napi_value SessionOpen(napi_env env, napi_callback_info info) {
  size_t count = 5;
  napi_value args[5], name, handle;
  std::string url, bearer, ca, proxy;
  napi_valuetype proxyType;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 5 ||
      !Read(env, args[0], &url) || !Read(env, args[1], &bearer) || !Read(env, args[2], &ca) ||
      napi_typeof(env, args[3], &proxyType) != napi_ok ||
      (proxyType != napi_null && !Read(env, args[3], &proxy)) ||
      napi_create_string_utf8(env, "MaiIM session", NAPI_AUTO_LENGTH, &name) != napi_ok) return Fail(env);
  auto socket = std::make_unique<Session>();
  if (napi_create_threadsafe_function(env, args[4], nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                      Deliver, &socket->sink) != napi_ok) return Fail(env);
  napi_unref_threadsafe_function(env, socket->sink);
  socket->socket = maiimSessionCreate(Emit, socket.get());
  if (!socket->socket ||
      !maiimSessionStart(socket->socket, url.c_str(), bearer.c_str(), ca.c_str(), proxy.c_str())) return Fail(env);
  auto holder = std::make_unique<Socket>(std::move(socket));
  if (napi_create_object(env, &handle) != napi_ok ||
      napi_type_tag_object(env, handle, &kSessionTag) != napi_ok ||
      napi_wrap(env, handle, holder.get(), FinalizeSocket, nullptr, nullptr) != napi_ok) return Fail(env);
  // Join active sockets before Node tears down its TSFNs on process exit.
  auto* value = holder.release();
  if (napi_add_env_cleanup_hook(env, CleanupSocket, value) != napi_ok) {
    value->reset();
    return Fail(env);
  }
  return handle;
}
napi_value SessionSend(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2], result;
  std::string text;
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok ||
      count != 2 || !Read(env, args[1], &text)) return Fail(env);
  auto* holder = SocketFrom(env, args[0]);
  if (!holder || !*holder) return Fail(env);
  const int ok = maiimSessionSend((*holder)->socket, text.data(), text.size());
  if (napi_get_boolean(env, ok != 0, &result) != napi_ok) return Fail(env);
  return result;
}

// Unpublish the handle synchronously. A DNS or TLS handshake may still be
// in flight, so perform the SDK's blocking join off the Electron UI thread.
napi_value SessionClose(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg, result, name;
  if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_undefined(env, &result) != napi_ok) return Fail(env);
  auto* holder = SocketFrom(env, arg);
  if (!holder) return Fail(env);
  if (!*holder) return result;
  napi_remove_env_cleanup_hook(env, CleanupSocket, holder);
  Socket socket = std::move(*holder);
  socket->closing.store(true);
  auto stop = [](napi_env, void* ptr) { static_cast<Session*>(ptr)->Stop(); };
  auto finish = [](napi_env env, napi_status, void* ptr) {
    Socket done(static_cast<Session*>(ptr));
    napi_delete_async_work(env, done->shutdown);
  };
  // If scheduling fails, destruction here still joins and frees the socket.
  if (napi_create_string_utf8(env, "MaiIM stop", NAPI_AUTO_LENGTH, &name) == napi_ok &&
      napi_create_async_work(env, nullptr, name, stop, finish, socket.get(), &socket->shutdown) == napi_ok) {
    if (napi_queue_async_work(env, socket->shutdown) == napi_ok) socket.release();
    else napi_delete_async_work(env, socket->shutdown);
  }
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor functions[] = {
    {"sessionOpen", nullptr, SessionOpen, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"sessionSend", nullptr, SessionSend, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"sessionClose", nullptr, SessionClose, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"create", nullptr, Create, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"call", nullptr, Call, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr}
  };
  if (napi_define_properties(env, exports, sizeof(functions) / sizeof(functions[0]), functions) != napi_ok) return Fail(env);
  return exports;
}
}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
